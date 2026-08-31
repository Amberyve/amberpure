import { DatabaseSync, backup as sqliteBackup } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const dbPath = process.env.DB_PATH || join(here, "data", "station.db");
mkdirSync(dirname(dbPath), { recursive: true });

export const db = new DatabaseSync(dbPath);

/* Writes a consistent copy of the live database to `dest`. Safe to call while
   the server is serving requests: SQLite's own backup API handles the WAL, so
   the copy is never half-written. */
export async function snapshotTo(dest) {
  mkdirSync(dirname(dest), { recursive: true });
  await sqliteBackup(db, dest);
  return dest;
}

db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS staff (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('owner','driver','helper')),
  route       TEXT CHECK (route IN ('in','out')),
  pin_hash    TEXT NOT NULL,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clients (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  name_key      TEXT NOT NULL UNIQUE,
  address       TEXT NOT NULL DEFAULT '',
  route         TEXT,
  phone         TEXT NOT NULL DEFAULT '',
  opening_round INTEGER NOT NULL DEFAULT 0,
  opening_slim  INTEGER NOT NULL DEFAULT 0,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS deliveries (
  id            TEXT PRIMARY KEY,
  date          TEXT NOT NULL,
  route         TEXT NOT NULL CHECK (route IN ('in','out')),
  client_id     TEXT NOT NULL REFERENCES clients(id),
  round_qty     INTEGER NOT NULL DEFAULT 0,
  slim_qty      INTEGER NOT NULL DEFAULT 0,
  price_round   REAL NOT NULL DEFAULT 0,
  price_slim    REAL NOT NULL DEFAULT 0,
  return_round  INTEGER NOT NULL DEFAULT 0,
  return_slim   INTEGER NOT NULL DEFAULT 0,
  amount        REAL NOT NULL DEFAULT 0,
  status        TEXT NOT NULL CHECK (status IN ('paid','lend')),
  note          TEXT NOT NULL DEFAULT '',
  entered_by    TEXT NOT NULL REFERENCES staff(id),
  settled_on    TEXT,
  settled_by    TEXT REFERENCES staff(id),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  deleted_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_deliv_date   ON deliveries(date)      WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_deliv_status ON deliveries(status)    WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_deliv_client ON deliveries(client_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id   TEXT,
  staff_name TEXT NOT NULL DEFAULT '',
  action     TEXT NOT NULL,
  entity     TEXT NOT NULL DEFAULT '',
  entity_id  TEXT NOT NULL DEFAULT '',
  detail     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
`);

/* ---- settings ---- */

const DEFAULT_SETTINGS = {
  stationName: "Water Station",
  routes: {
    in: { label: "Within Leganes", vehicle: "", priceRound: 25, priceSlim: 25 },
    out: { label: "Outside Leganes", vehicle: "", priceRound: 35, priceSlim: 35 },
  },
};

export function getSettings() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'config'").get();
  if (!row) return structuredClone(DEFAULT_SETTINGS);
  const saved = JSON.parse(row.value);
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    routes: {
      in: { ...DEFAULT_SETTINGS.routes.in, ...(saved.routes?.in || {}) },
      out: { ...DEFAULT_SETTINGS.routes.out, ...(saved.routes?.out || {}) },
    },
  };
}

export function saveSettings(next) {
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(JSON.stringify(next));
  return getSettings();
}

/* ---- audit ---- */

export function logAction(staff, action, entity, entityId, detail = "") {
  db.prepare(
    "INSERT INTO audit_log (staff_id, staff_name, action, entity, entity_id, detail, created_at) VALUES (?,?,?,?,?,?,?)"
  ).run(staff?.id ?? null, staff?.name ?? "", action, entity, String(entityId), detail, new Date().toISOString());
}

export function nowIso() {
  return new Date().toISOString();
}

export function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
