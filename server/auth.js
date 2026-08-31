import { scryptSync, randomBytes, timingSafeEqual, createHmac } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { db } from "./db.js";

const here = dirname(fileURLToPath(import.meta.url));

/* ---- server secret ----
   Read from env in production. Otherwise generate once and keep it on disk so
   sessions survive a restart. */
function loadSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const file = join(here, "data", "secret.key");
  mkdirSync(dirname(file), { recursive: true });
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  const secret = randomBytes(48).toString("hex");
  writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}
const SECRET = loadSecret();

/* ---- PIN hashing ---- */

export function hashPin(pin) {
  const salt = randomBytes(16);
  const key = scryptSync(String(pin), salt, 32);
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

export function verifyPin(pin, stored) {
  try {
    const [scheme, saltHex, keyHex] = String(stored).split("$");
    if (scheme !== "scrypt") return false;
    const key = scryptSync(String(pin), Buffer.from(saltHex, "hex"), 32);
    const expected = Buffer.from(keyHex, "hex");
    return key.length === expected.length && timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

/* ---- tokens (compact JWT, HS256) ---- */

const b64 = (buf) => Buffer.from(buf).toString("base64url");
const sign = (data) => createHmac("sha256", SECRET).update(data).digest("base64url");

export function issueToken(staff, days = 30) {
  const header = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64(
    JSON.stringify({
      sub: staff.id,
      name: staff.name,
      role: staff.role,
      exp: Math.floor(Date.now() / 1000) + days * 86400,
    })
  );
  const body = `${header}.${payload}`;
  return `${body}.${sign(body)}`;
}

export function readToken(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const body = `${parts[0]}.${parts[1]}`;
  const expected = sign(body);
  const a = Buffer.from(parts[2]);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString());
    if (claims.exp * 1000 < Date.now()) return null;
    return claims;
  } catch {
    return null;
  }
}

/* ---- request helper ---- */

export function currentStaff(req) {
  const header = req.headers["authorization"] || "";
  const claims = readToken(header.replace(/^Bearer\s+/i, ""));
  if (!claims) return null;
  const staff = db.prepare("SELECT * FROM staff WHERE id = ? AND active = 1").get(claims.sub);
  return staff || null;
}

/* ---- brute force slowdown ---- */

const attempts = new Map();

export function tooManyAttempts(key) {
  const rec = attempts.get(key);
  if (!rec) return false;
  if (Date.now() - rec.first > 15 * 60 * 1000) {
    attempts.delete(key);
    return false;
  }
  return rec.count >= 8;
}

export function noteFailure(key) {
  const rec = attempts.get(key);
  if (!rec || Date.now() - rec.first > 15 * 60 * 1000) attempts.set(key, { count: 1, first: Date.now() });
  else rec.count += 1;
}

export function clearFailures(key) {
  attempts.delete(key);
}
