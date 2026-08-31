import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db, getSettings, saveSettings, logAction, nowIso, newId, snapshotTo } from "./db.js";
import { hashPin, verifyPin, issueToken, currentStaff, tooManyAttempts, noteFailure, clearFailures } from "./auth.js";

/* Bumped whenever the API's response shapes change. The app compares this with
   its own copy and tells the user to reload rather than rendering a broken screen. */
export const APP_VERSION = "1.4.0";

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (msg) => new HttpError(400, msg);
const denied = (msg = "You do not have access to this.") => new HttpError(403, msg);

const keyOf = (name) => String(name || "").trim().toLowerCase().replace(/\s+/g, " ");
const int = (v) => Math.max(0, Math.trunc(Number(v) || 0));
const money = (v) => Math.max(0, Math.round((Number(v) || 0) * 100) / 100);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));

function requireStaff(req) {
  const staff = currentStaff(req);
  if (!staff) throw new HttpError(401, "Please sign in again.");
  return staff;
}
function requireOwner(req) {
  const staff = requireStaff(req);
  if (staff.role !== "owner") throw denied("Only the owner can do this.");
  return staff;
}

function shapeStaff(s) {
  return { id: s.id, name: s.name, role: s.role, route: s.route, active: !!s.active };
}

function findOrCreateClient(name, address, route) {
  const clean = String(name || "").trim();
  if (!clean) throw bad("A client name is required.");
  const k = keyOf(clean);
  const found = db.prepare("SELECT * FROM clients WHERE name_key = ?").get(k);
  if (found) {
    if (address && address !== found.address) {
      db.prepare("UPDATE clients SET address = ? WHERE id = ?").run(address, found.id);
      found.address = address;
    }
    return found;
  }
  const row = {
    id: newId(),
    name: clean,
    name_key: k,
    address: String(address || "").trim(),
    route: route || null,
    created_at: nowIso(),
  };
  db.prepare(
    "INSERT INTO clients (id,name,name_key,address,route,phone,opening_round,opening_slim,active,created_at) VALUES (?,?,?,?,?,'',0,0,1,?)"
  ).run(row.id, row.name, row.name_key, row.address, row.route, row.created_at);
  return db.prepare("SELECT * FROM clients WHERE id = ?").get(row.id);
}

const DELIVERY_SELECT = `
  SELECT d.*, c.name AS client_name, c.address AS client_address,
         s.name AS entered_by_name, t.name AS settled_by_name
    FROM deliveries d
    JOIN clients c ON c.id = d.client_id
    JOIN staff   s ON s.id = d.entered_by
    LEFT JOIN staff t ON t.id = d.settled_by
   WHERE d.deleted_at IS NULL`;

function shapeDelivery(r) {
  return {
    id: r.id,
    date: r.date,
    route: r.route,
    clientId: r.client_id,
    client: r.client_name,
    address: r.client_address,
    round: r.round_qty,
    slim: r.slim_qty,
    priceRound: r.price_round,
    priceSlim: r.price_slim,
    returnRound: r.return_round,
    returnSlim: r.return_slim,
    amount: r.amount,
    status: r.status,
    note: r.note,
    enteredBy: r.entered_by,
    enteredByName: r.entered_by_name,
    settledOn: r.settled_on,
    settledByName: r.settled_by_name,
    updatedAt: r.updated_at,
  };
}

/* ============================ routes ============================ */

export const routes = {
  "GET /api/status": () => {
    const count = db.prepare("SELECT COUNT(*) AS n FROM staff").get().n;
    return { needsSetup: count === 0, stationName: getSettings().stationName, version: APP_VERSION };
  },

  "POST /api/setup": (req, body) => {
    const count = db.prepare("SELECT COUNT(*) AS n FROM staff").get().n;
    if (count > 0) throw denied("This station is already set up.");
    const name = String(body.name || "").trim();
    const station = String(body.stationName || "").trim();
    const pin = String(body.pin || "");
    if (!name) throw bad("Enter your name.");
    if (!/^\d{4,8}$/.test(pin)) throw bad("The PIN must be 4 to 8 digits.");
    const owner = { id: newId(), name, role: "owner", route: null, active: 1, created_at: nowIso() };
    db.prepare("INSERT INTO staff (id,name,role,route,pin_hash,active,created_at) VALUES (?,?,?,?,?,1,?)").run(
      owner.id, owner.name, owner.role, null, hashPin(pin), owner.created_at
    );
    const settings = saveSettings({ ...getSettings(), stationName: station || "Water Station" });
    logAction(owner, "setup", "station", owner.id);
    return { token: issueToken(owner), staff: shapeStaff(owner), settings };
  },

  "GET /api/roster": () =>
    db.prepare("SELECT id,name,role,route FROM staff WHERE active = 1 ORDER BY role = 'owner' DESC, name").all(),

  "POST /api/login": (req, body) => {
    const id = String(body.staffId || "");
    const pin = String(body.pin || "");
    const gate = `${id}:${req.socket.remoteAddress}`;
    if (tooManyAttempts(gate)) throw new HttpError(429, "Too many wrong PINs. Wait 15 minutes.");
    const staff = db.prepare("SELECT * FROM staff WHERE id = ? AND active = 1").get(id);
    if (!staff || !verifyPin(pin, staff.pin_hash)) {
      noteFailure(gate);
      throw new HttpError(401, "Wrong PIN.");
    }
    clearFailures(gate);
    logAction(staff, "login", "staff", staff.id);
    return { token: issueToken(staff), staff: shapeStaff(staff), settings: getSettings() };
  },

  "GET /api/me": (req) => {
    const staff = requireStaff(req);
    return { staff: shapeStaff(staff), settings: getSettings(), version: APP_VERSION };
  },

  "POST /api/pin": (req, body) => {
    const staff = requireStaff(req);
    if (!verifyPin(String(body.current || ""), staff.pin_hash)) throw bad("Your current PIN is wrong.");
    const pin = String(body.next || "");
    if (!/^\d{4,8}$/.test(pin)) throw bad("The new PIN must be 4 to 8 digits.");
    db.prepare("UPDATE staff SET pin_hash = ? WHERE id = ?").run(hashPin(pin), staff.id);
    logAction(staff, "pin.change", "staff", staff.id);
    return { ok: true };
  },

  /* ---------------- deliveries ---------------- */

  "GET /api/deliveries": (req, body, query) => {
    requireStaff(req);
    if (query.date) {
      if (!isDate(query.date)) throw bad("Bad date.");
      return db.prepare(`${DELIVERY_SELECT} AND d.date = ? ORDER BY d.created_at`).all(query.date).map(shapeDelivery);
    }
    const from = isDate(query.from) ? query.from : "0000-01-01";
    const to = isDate(query.to) ? query.to : "9999-12-31";
    return db.prepare(`${DELIVERY_SELECT} AND d.date BETWEEN ? AND ? ORDER BY d.date DESC, d.created_at`)
      .all(from, to).map(shapeDelivery);
  },

  "POST /api/deliveries": (req, body) => {
    const staff = requireStaff(req);
    const id = String(body.id || newId());
    const existing = db.prepare("SELECT * FROM deliveries WHERE id = ?").get(id);
    if (existing) return shapeDelivery(db.prepare(`${DELIVERY_SELECT} AND d.id = ?`).get(id)); // retry of a queued save

    const date = isDate(body.date) ? body.date : new Date().toISOString().slice(0, 10);
    const route = body.route === "out" ? "out" : "in";
    const client = findOrCreateClient(body.client, body.address, route);

    const round = int(body.round), slim = int(body.slim);
    const rr = int(body.returnRound), rs = int(body.returnSlim);
    if (round + slim + rr + rs === 0) throw bad("Enter at least one container delivered or picked up.");

    const priceRound = money(body.priceRound);
    const priceSlim = money(body.priceSlim);
    const amount = money(round * priceRound + slim * priceSlim);
    const status = amount === 0 ? "paid" : body.status === "lend" ? "lend" : "paid";
    const now = nowIso();

    db.prepare(`INSERT INTO deliveries
      (id,date,route,client_id,round_qty,slim_qty,price_round,price_slim,return_round,return_slim,
       amount,status,note,entered_by,settled_on,settled_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, date, route, client.id, round, slim, priceRound, priceSlim, rr, rs,
      amount, status, String(body.note || "").trim(), staff.id,
      status === "paid" && amount > 0 ? date : null,
      status === "paid" && amount > 0 ? staff.id : null,
      now, now
    );
    logAction(staff, "delivery.create", "delivery", id, `${client.name} ${amount}`);
    return shapeDelivery(db.prepare(`${DELIVERY_SELECT} AND d.id = ?`).get(id));
  },

  "PATCH /api/deliveries/:id": (req, body, query, params) => {
    const staff = requireStaff(req);
    const row = db.prepare("SELECT * FROM deliveries WHERE id = ? AND deleted_at IS NULL").get(params.id);
    if (!row) throw new HttpError(404, "That delivery is gone.");
    if (staff.role !== "owner" && row.entered_by !== staff.id) throw denied("You can only change entries you logged.");

    const client = body.client ? findOrCreateClient(body.client, body.address, body.route || row.route) : { id: row.client_id };
    const round = body.round === undefined ? row.round_qty : int(body.round);
    const slim = body.slim === undefined ? row.slim_qty : int(body.slim);
    const rr = body.returnRound === undefined ? row.return_round : int(body.returnRound);
    const rs = body.returnSlim === undefined ? row.return_slim : int(body.returnSlim);
    if (round + slim + rr + rs === 0) throw bad("Enter at least one container delivered or picked up.");

    const priceRound = body.priceRound === undefined ? row.price_round : money(body.priceRound);
    const priceSlim = body.priceSlim === undefined ? row.price_slim : money(body.priceSlim);
    const amount = money(round * priceRound + slim * priceSlim);
    const route = body.route === "out" ? "out" : body.route === "in" ? "in" : row.route;
    const status = amount === 0 ? "paid" : body.status === "lend" ? "lend" : body.status === "paid" ? "paid" : row.status;

    db.prepare(`UPDATE deliveries SET date=?, route=?, client_id=?, round_qty=?, slim_qty=?,
      price_round=?, price_slim=?, return_round=?, return_slim=?, amount=?, status=?, note=?,
      settled_on=?, settled_by=?, updated_at=? WHERE id=?`).run(
      isDate(body.date) ? body.date : row.date, route, client.id, round, slim,
      priceRound, priceSlim, rr, rs, amount, status, body.note === undefined ? row.note : String(body.note).trim(),
      status === "paid" && amount > 0 ? (row.settled_on || nowIso().slice(0, 10)) : null,
      status === "paid" && amount > 0 ? (row.settled_by || staff.id) : null,
      nowIso(), params.id
    );
    logAction(staff, "delivery.update", "delivery", params.id);
    return shapeDelivery(db.prepare(`${DELIVERY_SELECT} AND d.id = ?`).get(params.id));
  },

  "POST /api/deliveries/:id/settle": (req, body, query, params) => {
    const staff = requireStaff(req);
    const row = db.prepare("SELECT * FROM deliveries WHERE id = ? AND deleted_at IS NULL").get(params.id);
    if (!row) throw new HttpError(404, "That delivery is gone.");
    if (row.amount === 0) throw bad("This entry has nothing to collect.");
    const status = body.status === "lend" ? "lend" : "paid";
    db.prepare("UPDATE deliveries SET status=?, settled_on=?, settled_by=?, updated_at=? WHERE id=?").run(
      status,
      status === "paid" ? nowIso().slice(0, 10) : null,
      status === "paid" ? staff.id : null,
      nowIso(), params.id
    );
    logAction(staff, status === "paid" ? "delivery.collect" : "delivery.unpay", "delivery", params.id, String(row.amount));
    return shapeDelivery(db.prepare(`${DELIVERY_SELECT} AND d.id = ?`).get(params.id));
  },

  "DELETE /api/deliveries/:id": (req, body, query, params) => {
    const staff = requireStaff(req);
    const row = db.prepare("SELECT * FROM deliveries WHERE id = ? AND deleted_at IS NULL").get(params.id);
    if (!row) throw new HttpError(404, "That delivery is gone.");
    if (staff.role !== "owner" && row.entered_by !== staff.id) throw denied("You can only delete entries you logged.");
    db.prepare("UPDATE deliveries SET deleted_at = ? WHERE id = ?").run(nowIso(), params.id);
    logAction(staff, "delivery.delete", "delivery", params.id, String(row.amount));
    return { ok: true };
  },

  /* ---------------- day summary, utang, jugs ---------------- */

  "GET /api/summary": (req, body, query) => {
    requireStaff(req);
    const date = isDate(query.date) ? query.date : new Date().toISOString().slice(0, 10);
    const rows = db.prepare(`${DELIVERY_SELECT} AND d.date = ?`).all(date).map(shapeDelivery);
    const s = {
      date, collected: 0, utang: 0, round: 0, slim: 0, empties: 0, count: rows.length,
      byRoute: { in: { jugs: 0, amount: 0, count: 0 }, out: { jugs: 0, amount: 0, count: 0 } },
    };
    for (const r of rows) {
      if (r.status === "paid") s.collected += r.amount; else s.utang += r.amount;
      s.round += r.round; s.slim += r.slim; s.empties += r.returnRound + r.returnSlim;
      const b = s.byRoute[r.route];
      b.jugs += r.round + r.slim; b.amount += r.amount; b.count += 1;
    }
    s.collected = money(s.collected); s.utang = money(s.utang);
    return { summary: s, deliveries: rows };
  },

  "GET /api/utang": (req) => {
    requireStaff(req);
    const rows = db.prepare(`${DELIVERY_SELECT} AND d.status = 'lend' AND d.amount > 0 ORDER BY d.date`)
      .all().map(shapeDelivery);
    const byClient = new Map();
    for (const r of rows) {
      if (!byClient.has(r.clientId)) byClient.set(r.clientId, { clientId: r.clientId, client: r.client, total: 0, items: [] });
      const g = byClient.get(r.clientId);
      g.items.push(r);
      g.total = money(g.total + r.amount);
    }
    return {
      total: money(rows.reduce((a, r) => a + r.amount, 0)),
      count: rows.length,
      clients: [...byClient.values()].sort((a, b) => b.total - a.total),
    };
  },

  "GET /api/jugs": (req) => {
    requireStaff(req);
    const rows = db.prepare(`
      SELECT c.id, c.name, c.address, c.opening_round, c.opening_slim,
             COALESCE(SUM(d.round_qty - d.return_round), 0)  AS net_round,
             COALESCE(SUM(d.slim_qty  - d.return_slim ), 0)  AS net_slim,
             MAX(d.date) AS last_date
        FROM clients c
        LEFT JOIN deliveries d ON d.client_id = c.id AND d.deleted_at IS NULL
       GROUP BY c.id
       ORDER BY (COALESCE(SUM(d.round_qty - d.return_round),0) + c.opening_round
               + COALESCE(SUM(d.slim_qty  - d.return_slim ),0) + c.opening_slim) DESC`).all();
    const clients = rows
      .map((r) => ({
        clientId: r.id, client: r.name, address: r.address, lastDate: r.last_date,
        round: r.net_round + r.opening_round, slim: r.net_slim + r.opening_slim,
        openingRound: r.opening_round, openingSlim: r.opening_slim,
      }))
      .filter((c) => c.round !== 0 || c.slim !== 0);
    return {
      totalOut: clients.reduce((a, c) => a + Math.max(0, c.round) + Math.max(0, c.slim), 0),
      round: clients.reduce((a, c) => a + Math.max(0, c.round), 0),
      slim: clients.reduce((a, c) => a + Math.max(0, c.slim), 0),
      clients,
    };
  },

  /* ---------------- clients ---------------- */

  "GET /api/clients": (req) => {
    requireStaff(req);
    return db.prepare("SELECT id,name,address,route,phone,opening_round,opening_slim FROM clients WHERE active = 1 ORDER BY name")
      .all()
      .map((c) => ({ id: c.id, name: c.name, address: c.address, route: c.route, phone: c.phone, openingRound: c.opening_round, openingSlim: c.opening_slim }));
  },

  "PATCH /api/clients/:id": (req, body, query, params) => {
    const staff = requireStaff(req);
    const c = db.prepare("SELECT * FROM clients WHERE id = ?").get(params.id);
    if (!c) throw new HttpError(404, "No such client.");
    const openingChanged = body.openingRound !== undefined || body.openingSlim !== undefined;
    if (openingChanged && staff.role !== "owner") throw denied("Only the owner can set opening jug balances.");
    const name = body.name === undefined ? c.name : String(body.name).trim();
    if (!name) throw bad("A client name is required.");
    db.prepare("UPDATE clients SET name=?, name_key=?, address=?, phone=?, route=?, opening_round=?, opening_slim=? WHERE id=?").run(
      name, keyOf(name),
      body.address === undefined ? c.address : String(body.address).trim(),
      body.phone === undefined ? c.phone : String(body.phone).trim(),
      body.route === undefined ? c.route : body.route,
      body.openingRound === undefined ? c.opening_round : Math.trunc(Number(body.openingRound) || 0),
      body.openingSlim === undefined ? c.opening_slim : Math.trunc(Number(body.openingSlim) || 0),
      params.id
    );
    logAction(staff, "client.update", "client", params.id);
    return { ok: true };
  },

  /* ---------------- reports ---------------- */

  "GET /api/report": (req, body, query) => {
    requireOwner(req);
    const now = new Date().toISOString().slice(0, 10);
    let from = isDate(query.from) ? query.from : now.slice(0, 7) + "-01";
    let to = isDate(query.to) ? query.to : now;
    if (from > to) [from, to] = [to, from];

    const rows = db.prepare(`${DELIVERY_SELECT} AND d.date BETWEEN ? AND ? ORDER BY d.date`).all(from, to).map(shapeDelivery);

    const span = Math.round((new Date(to + "T12:00:00") - new Date(from + "T12:00:00")) / 86400000) + 1;

    const r = {
      from, to, span,
      sales: 0, collected: 0, utang: 0, round: 0, slim: 0, empties: 0,
      deliveries: rows.length, days: new Set(),
      byRoute: { in: { amount: 0, jugs: 0, count: 0 }, out: { amount: 0, jugs: 0, count: 0 } },
      byStaff: {}, byClient: {},
    };
    for (const d of rows) {
      r.sales += d.amount;
      if (d.status === "paid") r.collected += d.amount; else r.utang += d.amount;
      r.round += d.round; r.slim += d.slim; r.empties += d.returnRound + d.returnSlim;
      r.days.add(d.date);
      const b = r.byRoute[d.route]; b.amount += d.amount; b.jugs += d.round + d.slim; b.count += 1;
      r.byStaff[d.enteredByName] = money((r.byStaff[d.enteredByName] || 0) + d.amount);
      r.byClient[d.client] = money((r.byClient[d.client] || 0) + d.amount);
    }
    for (const k of ["sales", "collected", "utang"]) r[k] = money(r[k]);
    for (const k of ["in", "out"]) r.byRoute[k].amount = money(r.byRoute[k].amount);

    const activeDays = r.days.size;
    return {
      ...r,
      days: activeDays,
      perActiveDay: money(activeDays ? r.sales / activeDays : 0),
      topClients: Object.entries(r.byClient).sort((a, b) => b[1] - a[1]).slice(0, 10),
      byStaff: Object.entries(r.byStaff).sort((a, b) => b[1] - a[1]),
    };
  },

  "GET /api/export": (req, body, query) => {
    requireOwner(req);
    const from = isDate(query.from) ? query.from : "0000-01-01";
    const to = isDate(query.to) ? query.to : "9999-12-31";
    const rows = db.prepare(`${DELIVERY_SELECT} AND d.date BETWEEN ? AND ? ORDER BY d.date, d.created_at`).all(from, to);
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const head = ["Date", "Route", "Client", "Address", "Round", "Slim", "Price round", "Price slim",
      "Empties round", "Empties slim", "Amount", "Status", "Settled on", "Logged by", "Note"];
    const lines = [head.join(",")];
    for (const r of rows) {
      lines.push([
        r.date, r.route === "in" ? "Within Leganes" : "Outside Leganes", r.client_name, r.client_address,
        r.round_qty, r.slim_qty, r.price_round, r.price_slim, r.return_round, r.return_slim,
        r.amount, r.status === "paid" ? "Paid" : "Utang", r.settled_on || "", r.entered_by_name, r.note,
      ].map(esc).join(","));
    }
    return { __csv: lines.join("\r\n"), __filename: `sales-${from}-to-${to}.csv` };
  },

  /* ---------------- staff and settings ---------------- */

  "GET /api/staff": (req) => {
    requireOwner(req);
    return db.prepare("SELECT id,name,role,route,active FROM staff ORDER BY role = 'owner' DESC, name")
      .all().map((s) => ({ ...s, active: !!s.active }));
  },

  "POST /api/staff": (req, body) => {
    const owner = requireOwner(req);
    const name = String(body.name || "").trim();
    const pin = String(body.pin || "");
    const role = body.role === "helper" ? "helper" : body.role === "owner" ? "owner" : "driver";
    if (!name) throw bad("Enter a name.");
    if (!/^\d{4,8}$/.test(pin)) throw bad("The PIN must be 4 to 8 digits.");
    const id = newId();
    db.prepare("INSERT INTO staff (id,name,role,route,pin_hash,active,created_at) VALUES (?,?,?,?,?,1,?)").run(
      id, name, role, body.route === "in" || body.route === "out" ? body.route : null, hashPin(pin), nowIso()
    );
    logAction(owner, "staff.create", "staff", id, `${name} (${role})`);
    return db.prepare("SELECT id,name,role,route,active FROM staff WHERE id = ?").get(id);
  },

  "PATCH /api/staff/:id": (req, body, query, params) => {
    const owner = requireOwner(req);
    const s = db.prepare("SELECT * FROM staff WHERE id = ?").get(params.id);
    if (!s) throw new HttpError(404, "No such staff member.");
    if (s.role === "owner" && body.role && body.role !== "owner") {
      const owners = db.prepare("SELECT COUNT(*) AS n FROM staff WHERE role = 'owner' AND active = 1").get().n;
      if (owners <= 1) throw bad("You need at least one owner.");
    }
    if (body.pin !== undefined) {
      if (!/^\d{4,8}$/.test(String(body.pin))) throw bad("The PIN must be 4 to 8 digits.");
      db.prepare("UPDATE staff SET pin_hash = ? WHERE id = ?").run(hashPin(String(body.pin)), params.id);
      logAction(owner, "staff.pin_reset", "staff", params.id, s.name);
    }
    db.prepare("UPDATE staff SET name=?, role=?, route=?, active=? WHERE id=?").run(
      body.name === undefined ? s.name : String(body.name).trim() || s.name,
      body.role === undefined ? s.role : body.role,
      body.route === undefined ? s.route : (body.route === "in" || body.route === "out" ? body.route : null),
      body.active === undefined ? s.active : (body.active ? 1 : 0),
      params.id
    );
    logAction(owner, "staff.update", "staff", params.id, s.name);
    return db.prepare("SELECT id,name,role,route,active FROM staff WHERE id = ?").get(params.id);
  },

  "DELETE /api/staff/:id": (req, body, query, params) => {
    const owner = requireOwner(req);
    if (params.id === owner.id) throw bad("You cannot remove yourself.");
    const s = db.prepare("SELECT * FROM staff WHERE id = ?").get(params.id);
    if (!s) throw new HttpError(404, "No such staff member.");
    const used = db.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE entered_by = ?").get(params.id).n;
    if (used > 0) {
      db.prepare("UPDATE staff SET active = 0 WHERE id = ?").run(params.id);
      logAction(owner, "staff.deactivate", "staff", params.id, s.name);
      return { ok: true, deactivated: true, message: "This person has delivery history, so they were taken off the roster instead of deleted." };
    }
    db.prepare("DELETE FROM staff WHERE id = ?").run(params.id);
    logAction(owner, "staff.delete", "staff", params.id, s.name);
    return { ok: true, deactivated: false };
  },

  "GET /api/settings": (req) => {
    requireStaff(req);
    return getSettings();
  },

  "PUT /api/settings": (req, body) => {
    const owner = requireOwner(req);
    const cur = getSettings();
    const next = {
      stationName: String(body.stationName || cur.stationName).trim() || cur.stationName,
      routes: {
        in: { ...cur.routes.in, ...(body.routes?.in || {}), priceRound: money(body.routes?.in?.priceRound ?? cur.routes.in.priceRound), priceSlim: money(body.routes?.in?.priceSlim ?? cur.routes.in.priceSlim) },
        out: { ...cur.routes.out, ...(body.routes?.out || {}), priceRound: money(body.routes?.out?.priceRound ?? cur.routes.out.priceRound), priceSlim: money(body.routes?.out?.priceSlim ?? cur.routes.out.priceSlim) },
      },
    };
    logAction(owner, "settings.update", "settings", "config");
    return saveSettings(next);
  },

  /* Owner-only copy of the whole database, so a hosted station is not relying
     on the host's disk being the only place the records exist. */
  "GET /api/backup/download": async (req) => {
    const owner = requireOwner(req);
    const tmp = join(tmpdir(), `station-snapshot-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
    try {
      await snapshotTo(tmp);
      const file = readFileSync(tmp);
      logAction(owner, "backup.download", "station", "database", `${file.length} bytes`);
      return {
        __file: file,
        __filename: `station-backup-${nowIso().slice(0, 10)}.db`,
        __mime: "application/vnd.sqlite3",
      };
    } finally {
      rmSync(tmp, { force: true });
    }
  },

  "GET /api/audit": (req, body, query) => {
    requireOwner(req);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 100));
    return db.prepare("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?").all(limit);
  },
};

export { HttpError };
