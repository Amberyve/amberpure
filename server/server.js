import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { join, extname, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { networkInterfaces } from "node:os";
import { routes, HttpError } from "./api.js";
import { db } from "./db.js";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = join(here, "..", "web");
const PORT = Number(process.env.PORT) || 4000;
const HOST = process.env.HOST || "0.0.0.0";

/* ---- route table: split into static and parameterised ---- */

const table = Object.entries(routes).map(([key, handler]) => {
  const [method, path] = key.split(" ");
  const parts = path.split("/").filter(Boolean);
  return { method, parts, handler, params: parts.some((p) => p.startsWith(":")) };
});

function match(method, pathname) {
  const parts = pathname.split("/").filter(Boolean);
  for (const r of table) {
    if (r.method !== method || r.parts.length !== parts.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < parts.length; i++) {
      if (r.parts[i].startsWith(":")) params[r.parts[i].slice(1)] = decodeURIComponent(parts[i]);
      else if (r.parts[i] !== parts[i]) { ok = false; break; }
    }
    if (ok) return { handler: r.handler, params };
  }
  return null;
}

/* ---- static files ---- */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

async function serveStatic(pathname, res, req) {
  let rel = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "");
  if (rel === "/" || rel === "\\") rel = "/index.html";
  let file = join(webRoot, rel);
  if (!file.startsWith(webRoot)) return send(res, 403, { error: "Nope." });

  let info;
  try {
    info = await stat(file);
    if (info.isDirectory()) {
      file = join(file, "index.html");
      info = await stat(file);
    }
  } catch {
    file = join(webRoot, "index.html"); // single page app fallback
    try { info = await stat(file); } catch { return send(res, 404, { error: "Not found." }); }
  }

  /* The app code must never be served stale. An old cached app.js talking to a
     newer server is a version mismatch that breaks screens in confusing ways, so
     everything revalidates. The ETag keeps that cheap: unchanged files 304. */
  const tag = `"${info.size.toString(36)}-${info.mtimeMs.toString(36)}"`;
  if (req.headers["if-none-match"] === tag) {
    res.writeHead(304, { ETag: tag, "Cache-Control": "no-cache" });
    return res.end();
  }

  try {
    const buf = await readFile(file);
    const ext = extname(file);
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": "no-cache",
      ETag: tag,
    });
    res.end(buf);
  } catch {
    send(res, 404, { error: "Not found." });
  }
}

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 512 * 1024) { reject(new HttpError(413, "That request is too big.")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString())); }
      catch { reject(new HttpError(400, "The request was not valid JSON.")); }
    });
    req.on("error", reject);
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": req.headers.origin || "*",
      "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,PUT,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type,Authorization",
      "Access-Control-Max-Age": "86400",
    });
    return res.end();
  }
  if (req.headers.origin) res.setHeader("Access-Control-Allow-Origin", req.headers.origin);

  if (!url.pathname.startsWith("/api/")) return serveStatic(url.pathname, res, req);

  const hit = match(req.method, url.pathname);
  if (!hit) return send(res, 404, { error: "No such endpoint." });

  try {
    const body = req.method === "GET" || req.method === "DELETE" ? {} : await readBody(req);
    const query = Object.fromEntries(url.searchParams);
    const result = await hit.handler(req, body, query, hit.params);

    if (result && result.__file !== undefined) {
      res.writeHead(200, {
        "Content-Type": result.__mime || "application/octet-stream",
        "Content-Length": result.__file.length,
        "Content-Disposition": `attachment; filename="${result.__filename}"`,
        "Cache-Control": "no-store",
      });
      return res.end(result.__file);
    }
    if (result && result.__csv !== undefined) {
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${result.__filename}"`,
      });
      return res.end("\uFEFF" + result.__csv);
    }
    send(res, 200, result ?? { ok: true });
  } catch (err) {
    if (err instanceof HttpError) return send(res, err.status, { error: err.message });
    console.error("[error]", req.method, url.pathname, err);
    send(res, 500, { error: "Something went wrong on the server." });
  }
});

function lanAddress() {
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === "IPv4" && !net.internal) return net.address;
    }
  }
  return "localhost";
}

server.listen(PORT, HOST, () => {
  const staff = db.prepare("SELECT COUNT(*) AS n FROM staff").get().n;
  console.log(`\n  Water station server running`);
  console.log(`  On this computer   http://localhost:${PORT}`);
  console.log(`  On the same wifi   http://${lanAddress()}:${PORT}`);
  console.log(staff === 0 ? `  Open it to set up your station.\n` : `  ${staff} staff on the roster.\n`);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    console.log("\n  Closing the database cleanly.");
    try { db.close(); } catch {}
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000);
  });
}
