/* End-to-end check. Run with: node test.mjs */
import { spawn } from "node:child_process";
import { rmSync, mkdirSync, readFileSync } from "node:fs";

const BASE = "http://localhost:4111";
let pass = 0, fail = 0;

const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  <- " + extra : "")); }
};

async function call(path, { method = "GET", body, token, raw = false } = {}) {
  const headers = {};
  if (body) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = "Bearer " + token;
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (raw) return { status: res.status, text: await res.text() };
  let data = null;
  try { data = JSON.parse(await res.text()); } catch {}
  return { status: res.status, data };
}

rmSync("./server/data", { recursive: true, force: true });
mkdirSync("./server/data", { recursive: true });

const srv = spawn(process.execPath, ["server/server.js"], {
  env: { ...process.env, PORT: "4111", DB_PATH: "./server/data/test.db", SESSION_SECRET: "test-secret" },
  stdio: ["ignore", "pipe", "pipe"],
});
srv.stderr.on("data", (d) => { const s = d.toString(); if (!s.includes("ExperimentalWarning") && !s.includes("trace-warnings")) process.stderr.write(s); });

for (let i = 0; i < 50; i++) {
  try { await fetch(BASE + "/api/status"); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
}

const day = new Date().toISOString().slice(0, 10);
const month = day.slice(0, 7);

try {
  console.log("\nSetup and auth");
  let r = await call("/api/status");
  ok("fresh server needs setup", r.data.needsSetup === true);

  r = await call("/api/setup", { method: "POST", body: { name: "Maria", stationName: "Leganes Aqua", pin: "4321" } });
  ok("owner created", r.status === 200 && r.data.staff.role === "owner");
  const owner = r.data.token;

  r = await call("/api/setup", { method: "POST", body: { name: "Hacker", stationName: "X", pin: "0000" } });
  ok("setup cannot run twice", r.status === 403);

  r = await call("/api/status");
  ok("station name saved", r.data.stationName === "Leganes Aqua" && r.data.needsSetup === false);

  console.log("\nStaff roster");
  const staffIds = {};
  for (const [name, role, route, pin] of [
    ["Jun", "driver", "in", "1111"], ["Boy", "helper", "in", "2222"],
    ["Ric", "driver", "out", "3333"], ["Nene", "helper", "out", "4444"],
  ]) {
    const res = await call("/api/staff", { method: "POST", token: owner, body: { name, role, route, pin } });
    staffIds[name] = res.data?.id;
  }
  ok("four staff added", Object.values(staffIds).every(Boolean));

  r = await call("/api/roster");
  ok("roster is public and hides PINs", r.status === 200 && r.data.length === 5 && !JSON.stringify(r.data).includes("pin_hash"));

  r = await call("/api/login", { method: "POST", body: { staffId: staffIds.Jun, pin: "0000" } });
  ok("wrong PIN rejected", r.status === 401);

  r = await call("/api/login", { method: "POST", body: { staffId: staffIds.Jun, pin: "1111" } });
  ok("driver signs in", r.status === 200);
  const jun = r.data.token;

  r = await call("/api/login", { method: "POST", body: { staffId: staffIds.Ric, pin: "3333" } });
  const ric = r.data.token;

  r = await call("/api/me", { token: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.bad" });
  ok("forged token rejected", r.status === 401);

  console.log("\nPermissions");
  r = await call("/api/report?month=" + month, { token: jun });
  ok("driver cannot see reports", r.status === 403);
  r = await call("/api/staff", { token: jun });
  ok("driver cannot list staff", r.status === 403);
  r = await call("/api/settings", { method: "PUT", token: jun, body: { stationName: "Hacked" } });
  ok("driver cannot change prices", r.status === 403);
  r = await call("/api/report?month=" + month, { token: owner });
  ok("owner can see reports", r.status === 200);

  console.log("\nLogging deliveries");
  r = await call("/api/deliveries", { method: "POST", token: jun, body: {
    id: "d1", date: day, route: "in", client: "Aling Nena Sari-sari", address: "Brgy Guihaman",
    round: 4, slim: 2, priceRound: 25, priceSlim: 25, returnRound: 3, returnSlim: 0, status: "paid" } });
  ok("in-town delivery saved", r.status === 200 && r.data.amount === 150, JSON.stringify(r.data));
  ok("empties recorded", r.data?.returnRound === 3);

  r = await call("/api/deliveries", { method: "POST", token: jun, body: {
    id: "d1", date: day, route: "in", client: "Aling Nena Sari-sari", round: 99, slim: 99, priceRound: 25, priceSlim: 25 } });
  ok("retrying a queued save does not duplicate", r.data.round === 4);

  r = await call("/api/deliveries", { method: "POST", token: ric, body: {
    id: "d2", date: day, route: "out", client: "Zarraga Canteen", address: "Zarraga proper",
    round: 10, slim: 0, priceRound: 40, priceSlim: 40, status: "lend" } });
  ok("out-of-town utang at 40 pesos", r.data.amount === 400 && r.data.status === "lend");

  r = await call("/api/deliveries", { method: "POST", token: jun, body: {
    id: "d3", date: day, route: "in", client: "Aling Nena Sari-sari", round: 0, slim: 0, returnRound: 2, returnSlim: 0 } });
  ok("pickup-only entry allowed at zero peso", r.status === 200 && r.data.amount === 0 && r.data.status === "paid");

  r = await call("/api/deliveries", { method: "POST", token: jun, body: {
    id: "d4", date: day, route: "in", client: "Empty Test", round: 0, slim: 0, returnRound: 0, returnSlim: 0 } });
  ok("entry with nothing moved is refused", r.status === 400);

  r = await call("/api/deliveries", { method: "POST", token: jun, body: {
    id: "d5", date: day, route: "in", client: "Cheat", round: 5, priceRound: -100 } });
  ok("negative price clamped to zero", r.data.amount === 0);

  console.log("\nOwnership of entries");
  r = await call(`/api/deliveries/d2`, { method: "PATCH", token: jun, body: { round: 1 } });
  ok("driver cannot edit another driver's entry", r.status === 403);
  r = await call(`/api/deliveries/d2`, { method: "DELETE", token: jun });
  ok("driver cannot delete another driver's entry", r.status === 403);
  r = await call(`/api/deliveries/d5`, { method: "DELETE", token: jun });
  ok("driver can delete their own entry", r.status === 200);
  r = await call(`/api/deliveries/d2`, { method: "PATCH", token: owner, body: { note: "checked by owner" } });
  ok("owner can edit anyone's entry", r.status === 200 && r.data.note === "checked by owner");

  console.log("\nDay summary");
  r = await call("/api/summary?date=" + day, { token: jun });
  const s = r.data.summary;
  ok("collected total correct", s.collected === 150, "got " + s.collected);
  ok("utang total correct", s.utang === 400, "got " + s.utang);
  ok("round count correct", s.round === 14, "got " + s.round);
  ok("empties counted", s.empties === 5, "got " + s.empties);
  ok("route split correct", s.byRoute.in.amount === 150 && s.byRoute.out.amount === 400);

  console.log("\nUtang collection");
  r = await call("/api/utang", { token: jun });
  ok("one open utang of 400", r.data.total === 400 && r.data.count === 1);
  r = await call("/api/deliveries/d2/settle", { method: "POST", token: jun, body: { status: "paid" } });
  ok("helper or driver can collect payment", r.status === 200 && r.data.status === "paid");
  r = await call("/api/utang", { token: jun });
  ok("utang list now empty", r.data.total === 0);
  r = await call("/api/summary?date=" + day, { token: jun });
  ok("collected rolls up after payment", r.data.summary.collected === 550);

  console.log("\nContainer tracking");
  r = await call("/api/jugs", { token: jun });
  let nena = r.data.clients.find((c) => c.client.startsWith("Aling"));
  ok("net jugs = delivered minus returned", nena.round === -1 && nena.slim === 2, JSON.stringify(nena));
  const zar = r.data.clients.find((c) => c.client.startsWith("Zarraga"));
  ok("second client tracked", zar.round === 10);

  r = await call(`/api/clients/${nena.clientId}`, { method: "PATCH", token: jun, body: { openingRound: 5 } });
  ok("driver cannot set opening balance", r.status === 403);
  r = await call(`/api/clients/${nena.clientId}`, { method: "PATCH", token: owner, body: { openingRound: 5, openingSlim: 0 } });
  ok("owner sets opening balance", r.status === 200);
  r = await call("/api/jugs", { token: owner });
  nena = r.data.clients.find((c) => c.client.startsWith("Aling"));
  ok("opening balance folds into the total", nena.round === 4, "got " + nena.round);

  console.log("\nClients");
  r = await call("/api/clients", { token: jun });
  ok("client created once from the name", r.data.filter((c) => c.name.startsWith("Aling")).length === 1);
  ok("address remembered for autofill", r.data.find((c) => c.name.startsWith("Aling")).address === "Brgy Guihaman");

  console.log("\nDate range report");
  r = await call(`/api/report?from=${day}&to=${day}`, { token: owner });
  ok("single day range totals", r.data.sales === 550, "got " + r.data.sales);
  ok("all collected", r.data.collected === 550 && r.data.utang === 0);
  ok("per-staff breakdown present", r.data.byStaff.length === 2);
  ok("range echoed back", r.data.from === day && r.data.to === day && r.data.span === 1);
  ok("average per delivery day", r.data.perActiveDay === 550);

  const weekAgo = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
  r = await call(`/api/report?from=${weekAgo}&to=${day}`, { token: owner });
  ok("a 7 day range spans 7", r.data.span === 7, "got " + r.data.span);
  ok("totals unchanged over a wider window", r.data.sales === 550);

  const yearAgo = new Date(Date.now() - 300 * 86400000).toISOString().slice(0, 10);
  r = await call(`/api/report?from=${yearAgo}&to=${day}`, { token: owner });
  ok("a long range still totals correctly", r.data.sales === 550 && r.data.span === 301, `${r.data.sales} / ${r.data.span}`);
  ok("no chart payload is sent any more", r.data.series === undefined && r.data.grain === undefined);

  r = await call(`/api/report?from=${day}&to=${yearAgo}`, { token: owner });
  ok("backwards range is corrected, not rejected", r.status === 200 && r.data.from === yearAgo && r.data.to === day);

  const future = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  r = await call(`/api/report?from=${future}&to=${future}`, { token: owner });
  ok("a range with no deliveries returns zeroes", r.data.sales === 0 && r.data.deliveries === 0 && r.data.perActiveDay === 0);

  r = await call("/api/report", { token: owner });
  ok("no range given defaults to this month", r.data.from === month + "-01" && r.data.sales === 550);

  r = await call(`/api/report?from=nonsense&to=alsobad`, { token: owner });
  ok("junk dates fall back to the default range", r.status === 200 && r.data.from === month + "-01");

  r = await call(`/api/report?from=${day}&to=${day}`, { token: jun });
  ok("driver still cannot see reports", r.status === 403);

  r = await call(`/api/export?from=${day}&to=${day}`, { token: owner, raw: true });
  ok("CSV export has a header and rows", r.text.includes("Date,Route,Client") && r.text.split("\r\n").length === 4, String(r.text.split("\r\n").length));

  r = await call(`/api/export?from=${day}&to=${day}`, { token: jun, raw: true });
  ok("driver cannot export sales", r.status === 403);

  console.log("\nDatabase download");
  r = await call("/api/backup/download", { token: jun, raw: true });
  ok("driver cannot download the database", r.status === 403);

  const res = await fetch(BASE + "/api/backup/download", { headers: { Authorization: "Bearer " + owner } });
  ok("owner can download the database", res.ok);
  ok("served as a file attachment", /attachment; filename="station-backup-\d{4}-\d{2}-\d{2}\.db"/.test(res.headers.get("content-disposition") || ""), res.headers.get("content-disposition"));
  const buf = Buffer.from(await res.arrayBuffer());
  ok("it is a real SQLite file", buf.subarray(0, 15).toString() === "SQLite format 3");

  const { writeFileSync, rmSync: rmOne } = await import("node:fs");
  const copy = "./server/data/downloaded.db";
  writeFileSync(copy, buf);
  const { DatabaseSync } = await import("node:sqlite");
  const restored = new DatabaseSync(copy, { readOnly: true });
  const rows = restored.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE deleted_at IS NULL").get().n;
  const names = restored.prepare("SELECT name FROM clients ORDER BY name").all().map((x) => x.name);
  const people = restored.prepare("SELECT COUNT(*) AS n FROM staff").get().n;
  restored.close();
  rmOne(copy, { force: true });
  ok("the copy opens and holds the deliveries", rows === 3, "got " + rows);
  ok("clients came across", names.some((n) => n.startsWith("Aling")), names.join("/"));
  ok("staff came across", people === 5, "got " + people);

  const again = await fetch(BASE + "/api/summary?date=" + day, { headers: { Authorization: "Bearer " + owner } });
  ok("the live server still works after a backup", (await again.json()).summary.collected === 550);

  console.log("\nAudit trail");
  r = await call("/api/audit", { token: owner });
  ok("the download is written to the audit log", r.data.some((a) => a.action === "backup.download" && a.staff_name === "Maria"));
  ok("actions are logged with names", r.data.length > 8 && r.data.some((a) => a.action === "delivery.create" && a.staff_name === "Jun"));

  console.log("\nStaff removal");
  r = await call(`/api/staff/${staffIds.Jun}`, { method: "DELETE", token: owner });
  ok("staff with history is deactivated, not erased", r.data.deactivated === true);
  r = await call(`/api/staff/${staffIds.Nene}`, { method: "DELETE", token: owner });
  ok("staff with no history is removed", r.data.deactivated === false);
  r = await call("/api/summary?date=" + day, { token: owner });
  ok("history survives staff removal", r.data.summary.collected === 550);
  r = await call("/api/me", { token: jun });
  ok("deactivated staff can no longer use their session", r.status === 401);

  console.log("\nVersion handshake");
  r = await call("/api/status");
  ok("status reports a server version", /^\d+\.\d+\.\d+$/.test(r.data.version || ""), r.data.version);
  r = await call("/api/me", { token: owner });
  ok("me reports the same version", r.data.version === (await call("/api/status")).data.version);

  const html = await (await fetch(BASE + "/")).text();
  const appSrc = /src="(\/app\.js[^"]*)"/.exec(html);
  ok("the page loads app.js at a versioned url", appSrc && appSrc[1].includes("?v="), appSrc && appSrc[1]);
  ok("index.html itself is never cached", ((await fetch(BASE + "/")).headers.get("cache-control") || "").includes("no-cache"));
  const versioned = await fetch(BASE + appSrc[1]);
  ok("the versioned url serves the real file", versioned.ok && (await versioned.text()).includes("APP_VERSION"));

  const jsVer = /const APP_VERSION = "([^"]+)"/.exec(readFileSync("./web/app.js", "utf8"))[1];
  const apiVer = /export const APP_VERSION = "([^"]+)"/.exec(readFileSync("./server/api.js", "utf8"))[1];
  ok("app and server versions are in step", jsVer === apiVer, `app ${jsVer} vs server ${apiVer}`);

  console.log("\nCache safety");
  /* A browser holding an old app.js while the server runs new code is a version
     mismatch that silently breaks screens. App code must always revalidate. */
  for (const p of ["/app.js", "/styles.css", "/index.html", "/vendor/preact.mjs"]) {
    const res = await fetch(BASE + p);
    const cc = res.headers.get("cache-control") || "";
    ok(`${p} is never cached without revalidating`, cc.includes("no-cache") && !/max-age=[1-9]/.test(cc), cc);
    ok(`${p} sends an ETag so revalidation is cheap`, !!res.headers.get("etag"));
  }
  const first = await fetch(BASE + "/app.js");
  const etag = first.headers.get("etag");
  const second = await fetch(BASE + "/app.js", { headers: { "If-None-Match": etag } });
  ok("an unchanged file answers 304, not a full download", second.status === 304);
  const body = await second.text();
  ok("the 304 carries no body", body.length === 0);

  console.log("\nStatic files");
  for (const p of ["/", "/app.js", "/styles.css", "/vendor/preact.mjs", "/manifest.webmanifest", "/sw.js"]) {
    const res = await fetch(BASE + p);
    ok("serves " + p, res.ok);
  }
  const idx = await (await fetch(BASE + "/some/deep/link")).text();
  ok("unknown paths fall back to the app", idx.includes("<title>Water Station Log"));
} catch (err) {
  fail++;
  console.log("\n  CRASH: " + err.stack);
}

srv.kill("SIGTERM");
console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
