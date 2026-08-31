import { h, render } from "./vendor/preact.mjs";
import { useState, useEffect, useCallback, useRef, useMemo } from "./vendor/hooks.mjs";
import htm from "./vendor/htm.mjs";

const html = htm.bind(h);

/* ============================ helpers ============================ */

/* Must match APP_VERSION in server/api.js. If the two ever differ, this device is
   running code the server no longer speaks and needs a hard reload. */
const APP_VERSION = "1.4.0";

const TOKEN_KEY = "wsl.token";
const OUTBOX_KEY = "wsl.outbox";

const peso = (n) =>
  "\u20B1" + Number(n || 0).toLocaleString("en-PH", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

const today = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const shiftDay = (iso, n) => {
  const d = new Date(iso + "T12:00:00");
  d.setDate(d.getDate() + n);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const prettyDay = (iso) =>
  new Date(iso + "T12:00:00").toLocaleDateString("en-PH", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const localId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const roleWord = (r) => (r === "owner" ? "Owner" : r === "driver" ? "Driver" : "Helper");

function getToken() {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
function setToken(t) {
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch {}
}

/* A plain refresh will not shift a cached module or an old service worker, so
   clear both before reloading. */
async function hardReload() {
  try {
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
    if (window.caches) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch (e) {
    /* clearing is best effort; reload regardless */
  }
  location.reload();
}

async function api(path, { method = "GET", body, auth = true } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const token = getToken();
  if (auth && token) headers["Authorization"] = "Bearer " + token;

  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }

  if (res.status === 401 && auth) {
    setToken(null);
    const err = new Error(data?.error || "Please sign in again.");
    err.status = 401;
    throw err;
  }
  if (!res.ok) {
    const err = new Error(data?.error || "Something went wrong.");
    err.status = res.status;
    throw err;
  }
  return data;
}

/* ---- outbox: deliveries logged with no signal ---- */

function readOutbox() {
  try { return JSON.parse(localStorage.getItem(OUTBOX_KEY) || "[]"); } catch { return []; }
}
function writeOutbox(items) {
  try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(items)); } catch {}
}
function queueRequest(job) {
  const items = readOutbox();
  items.push({ ...job, queuedAt: Date.now() });
  writeOutbox(items);
}
async function flushOutbox() {
  let items = readOutbox();
  if (!items.length) return 0;
  const kept = [];
  let sent = 0;
  for (const job of items) {
    try {
      await api(job.path, { method: job.method, body: job.body });
      sent += 1;
    } catch (err) {
      // 4xx means the server rejected it for good; keep only network or server faults.
      if (!err.status || err.status >= 500) kept.push(job);
    }
  }
  writeOutbox(kept);
  return sent;
}

/* ============================ icons ============================ */

const svg = (d, extra = {}) =>
  html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
    stroke-linejoin="round" width=${extra.size || 20} height=${extra.size || 20} class=${extra.class || ""}>${d}</svg>`;

const Icon = {
  drop: (p = {}) => svg(html`<path d="M12 2.7 6.8 8a7.4 7.4 0 1 0 10.4 0Z" />`, p),
  left: (p = {}) => svg(html`<path d="m15 18-6-6 6-6" />`, p),
  right: (p = {}) => svg(html`<path d="m9 18 6-6-6-6" />`, p),
  plus: (p = {}) => svg(html`<path d="M12 5v14M5 12h14" />`, p),
  check: (p = {}) => svg(html`<path d="m20 6-11 11-5-5" />`, p),
  x: (p = {}) => svg(html`<path d="M18 6 6 18M6 6l12 12" />`, p),
  trash: (p = {}) => svg(html`<path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" />`, p),
  refresh: (p = {}) => svg(html`<path d="M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6" />`, p),
  out: (p = {}) => svg(html`<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />`, p),
  back: (p = {}) => svg(html`<path d="M9 14 4 9l5-5" /><path d="M4 9h11a5 5 0 0 1 0 10h-1" />`, p),
  box: (p = {}) => svg(html`<path d="M3 8h18v12H3z" /><path d="M3 8 5 3h14l2 5M12 8v12" />`, p),
  person: (p = {}) => svg(html`<circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" />`, p),
  copy: (p = {}) => svg(html`<rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" />`, p),
  down: (p = {}) => svg(html`<path d="M12 3v13m0 0 5-5m-5 5-5-5M4 21h16" />`, p),
};

/* ============================ shared bits ============================ */

function Field({ label, children }) {
  return html`<label class="field"><span>${label}</span>${children}</label>`;
}

function PinDots({ value, len = 4 }) {
  return html`<div class="pin-dots">
    ${Array.from({ length: len }, (_, i) => html`<i class=${value.length > i ? "on" : ""} />`)}
  </div>`;
}

function Keypad({ value, onChange, onDone, len = 4 }) {
  const press = (k) => {
    if (k === "del") return onChange(value.slice(0, -1));
    if (value.length >= len) return;
    const next = value + k;
    onChange(next);
    if (next.length === len) setTimeout(() => onDone(next), 130);
  };
  return html`<div class="keypad">
    ${["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((k) => html`<button onClick=${() => press(k)}>${k}</button>`)}
    <span />
    <button onClick=${() => press("0")}>0</button>
    <button class="ghost" onClick=${() => press("del")}>Delete</button>
  </div>`;
}

function Counter({ label, value, onChange, price, onPrice }) {
  const n = Number(value || 0);
  return html`<div>
    <div class="counter-line">
      <span>${label}</span>
      <div class="counter">
        <button class="minus" onClick=${() => onChange(Math.max(0, n - 1))} aria-label=${"One less " + label}>−</button>
        <input type="number" inputmode="numeric" value=${n}
          onInput=${(e) => onChange(Math.max(0, Math.trunc(Number(e.target.value) || 0)))} />
        <button class="plus" onClick=${() => onChange(n + 1)} aria-label=${"One more " + label}>+</button>
      </div>
    </div>
    ${onPrice && html`<div class="price-line">
      <span>Price each</span>
      <input type="number" inputmode="decimal" value=${price} onInput=${(e) => onPrice(Number(e.target.value) || 0)} />
      <span class="line-total">${peso(n * Number(price || 0))}</span>
    </div>`}
  </div>`;
}

/* ============================ setup ============================ */

function Setup({ onDone }) {
  const [step, setStep] = useState(0);
  const [station, setStation] = useState("");
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function finish(confirmPin) {
    if (confirmPin !== pin) {
      setErr("Those did not match. Start the PIN again.");
      setAgain("");
      setPin("");
      setStep(1);
      return;
    }
    setBusy(true);
    try {
      const out = await api("/api/setup", { method: "POST", auth: false, body: { name, stationName: station, pin } });
      onDone(out);
    } catch (e) {
      setErr(e.message);
      setBusy(false);
    }
  }

  return html`<div class="dark"><div class="inner">
    <span class="mark">${Icon.drop({ size: 32 })}</span>
    ${step === 0 && html`<div>
      <h1>Set up your station</h1>
      <p>This runs on your own server, so your sales stay with you. Start with your station name and owner account.</p>
      <label>Station name</label>
      <input value=${station} onInput=${(e) => setStation(e.target.value)} placeholder="e.g. Leganes Aqua Refilling" />
      <label>Your name</label>
      <input value=${name} onInput=${(e) => setName(e.target.value)} placeholder="Owner name" />
      <button class="btn btn-primary" style="margin-top:26px;background:#0d6f9e"
        disabled=${!station.trim() || !name.trim()} onClick=${() => setStep(1)}>Continue</button>
    </div>`}
    ${step === 1 && html`<div>
      <h1>Choose your owner PIN</h1>
      <p>Four digits. This unlocks prices, reports and staff settings, so keep it to yourself.</p>
      ${err && html`<p class="err">${err}</p>`}
      <${PinDots} value=${pin} />
      <${Keypad} value=${pin} onChange=${(v) => { setPin(v); setErr(""); }} onDone=${() => setStep(2)} />
    </div>`}
    ${step === 2 && html`<div>
      <h1>Enter it once more</h1>
      <p>${busy ? "Creating your station…" : "Type the same four digits again."}</p>
      ${err && html`<p class="err">${err}</p>`}
      <${PinDots} value=${again} />
      <${Keypad} value=${again} onChange=${(v) => { setAgain(v); setErr(""); }} onDone=${finish} />
    </div>`}
  </div></div>`;
}

/* ============================ sign in ============================ */

function SignIn({ stationName, onSignedIn }) {
  const [roster, setRoster] = useState(null);
  const [picked, setPicked] = useState(null);
  const [pin, setPin] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    api("/api/roster", { auth: false }).then(setRoster).catch(() => setRoster([]));
  }, []);

  async function submit(value) {
    try {
      const out = await api("/api/login", { method: "POST", auth: false, body: { staffId: picked.id, pin: value } });
      onSignedIn(out);
    } catch (e) {
      setErr(e.message);
      setPin("");
    }
  }

  if (picked) {
    return html`<div class="dark"><div class="inner">
      <button class="today-link" style="margin:0;display:inline-flex;align-items:center;gap:4px"
        onClick=${() => { setPicked(null); setPin(""); setErr(""); }}>${Icon.left({ size: 14 })} Back</button>
      <h1>Hi ${picked.name}</h1>
      <p>Enter your PIN to start logging deliveries.</p>
      ${err && html`<p class="err">${err}</p>`}
      <${PinDots} value=${pin} />
      <${Keypad} value=${pin} onChange=${(v) => { setPin(v); setErr(""); }} onDone=${submit} />
    </div></div>`;
  }

  return html`<div class="dark"><div class="inner">
    <span class="mark">${Icon.drop({ size: 32 })}</span>
    <h1>${stationName}</h1>
    <p>Tap your name to sign in.</p>
    ${roster === null && html`<p>Loading the roster…</p>`}
    ${roster && roster.length === 0 && html`<p>No one is on the roster yet. Ask the owner to add you.</p>`}
    <div class="roster">
      ${(roster || []).map((s) => html`<button key=${s.id} onClick=${() => setPicked(s)}>
        ${s.name}<span class="role">${roleWord(s.role)}</span>
      </button>`)}
    </div>
  </div></div>`;
}

/* ============================ delivery sheet ============================ */

function DeliverySheet({ draft, settings, clients, jugs, me, onClose, onSave, onDelete }) {
  const [d, setD] = useState(draft);
  const [showSuggest, setShowSuggest] = useState(false);
  const [err, setErr] = useState("");
  const isNew = !!draft.__new;

  const total = Number(d.round || 0) * Number(d.priceRound || 0) + Number(d.slim || 0) * Number(d.priceSlim || 0);
  const moved = Number(d.round || 0) + Number(d.slim || 0) + Number(d.returnRound || 0) + Number(d.returnSlim || 0);
  const valid = String(d.client || "").trim() && moved > 0;
  const mine = isNew || d.enteredBy === me.id || me.role === "owner";

  const heldNow = useMemo(() => {
    const key = String(d.client || "").trim().toLowerCase();
    const hit = (jugs?.clients || []).find((c) => c.client.trim().toLowerCase() === key);
    return hit || null;
  }, [d.client, jugs]);

  const priorNet = isNew ? 0 : { r: (draft.round || 0) - (draft.returnRound || 0), s: (draft.slim || 0) - (draft.returnSlim || 0) };
  const afterRound = (heldNow?.round || 0) - (isNew ? 0 : priorNet.r) + (Number(d.round || 0) - Number(d.returnRound || 0));
  const afterSlim = (heldNow?.slim || 0) - (isNew ? 0 : priorNet.s) + (Number(d.slim || 0) - Number(d.returnSlim || 0));

  const matches = String(d.client || "").trim()
    ? clients.filter((c) => c.name.toLowerCase().includes(d.client.trim().toLowerCase())).slice(0, 5)
    : [];

  function pickRoute(rk) {
    setD({ ...d, route: rk, priceRound: settings.routes[rk].priceRound, priceSlim: settings.routes[rk].priceSlim });
  }

  async function save() {
    setErr("");
    try {
      await onSave({ ...d, client: String(d.client).trim(), address: String(d.address || "").trim() });
    } catch (e) {
      setErr(e.message);
    }
  }

  return html`<div class="scrim" onClick=${(e) => e.target === e.currentTarget && onClose()}>
    <div class="sheet">
      <div class="sheet-bar">
        <button onClick=${onClose} aria-label="Close">${Icon.x({ size: 22 })}</button>
        <strong>${isNew ? "New delivery" : "Edit delivery"}</strong>
        <button class="go" disabled=${!valid} onClick=${save} aria-label="Save">${Icon.check({ size: 24 })}</button>
      </div>
      <div class="sheet-body">
        ${err && html`<p class="banner warn" style="border-radius:8px;margin-bottom:12px">${err}</p>`}

        <div class="pair">
          ${["in", "out"].map((rk) => html`<button key=${rk}
            class=${"seg " + (d.route === rk ? "on-" + rk : "off-" + rk)} onClick=${() => pickRoute(rk)}>
            ${settings.routes[rk].label}
          </button>`)}
        </div>

        <div class="rel">
          <${Field} label="Client name">
            <input value=${d.client} placeholder="Who received the water"
              onInput=${(e) => { setD({ ...d, client: e.target.value }); setShowSuggest(true); }}
              onFocus=${() => setShowSuggest(true)}
              onBlur=${() => setTimeout(() => setShowSuggest(false), 180)} />
          <//>
          ${showSuggest && matches.length > 0 && html`<div class="suggest">
            ${matches.map((c) => html`<button key=${c.id}
              onClick=${() => { setD({ ...d, client: c.name, address: c.address }); setShowSuggest(false); }}>
              ${c.name}<small>${c.address || "No address on file"}</small>
            </button>`)}
          </div>`}
        </div>

        ${heldNow && (heldNow.round !== 0 || heldNow.slim !== 0) && html`<p class="hint">
          Holding ${heldNow.round} round and ${heldNow.slim} slim of your containers right now.
        </p>`}

        <${Field} label="Address or landmark">
          <input value=${d.address} placeholder="Barangay, street, landmark"
            onInput=${(e) => setD({ ...d, address: e.target.value })} />
        <//>

        <div class="card">
          <h4>Water delivered</h4>
          <${Counter} label="Round containers" value=${d.round} onChange=${(v) => setD({ ...d, round: v })}
            price=${d.priceRound} onPrice=${(v) => setD({ ...d, priceRound: v })} />
          <div class="hr" />
          <${Counter} label="Slim containers" value=${d.slim} onChange=${(v) => setD({ ...d, slim: v })}
            price=${d.priceSlim} onPrice=${(v) => setD({ ...d, priceSlim: v })} />
        </div>

        <div class="card jugs">
          <h4>Empty containers picked up</h4>
          <${Counter} label="Round empties" value=${d.returnRound} onChange=${(v) => setD({ ...d, returnRound: v })} />
          <div class="hr" />
          <${Counter} label="Slim empties" value=${d.returnSlim} onChange=${(v) => setD({ ...d, returnSlim: v })} />
          <p class="hint">After saving, this client holds ${afterRound} round and ${afterSlim} slim.</p>
        </div>

        ${total > 0 && html`<div class="pair" style="margin-top:14px">
          <button class=${"seg " + (d.status === "paid" ? "on-paid" : "off-paid")}
            onClick=${() => setD({ ...d, status: "paid" })}>Paid today</button>
          <button class=${"seg " + (d.status === "lend" ? "on-lend" : "off-lend")}
            onClick=${() => setD({ ...d, status: "lend" })}>Utang</button>
        </div>`}

        <${Field} label="Note (optional)">
          <input value=${d.note} placeholder="Promised payment date, damaged jug…"
            onInput=${(e) => setD({ ...d, note: e.target.value })} />
        <//>

        <div class="total-bar">
          <span>${total > 0 ? "Amount for this delivery" : "Pickup only, no charge"}</span>
          <strong>${peso(total)}</strong>
        </div>

        ${!isNew && mine && html`<button class="btn btn-danger" style="margin-top:14px"
          onClick=${() => onDelete(d.id)}>${Icon.trash({ size: 16 })} Delete this delivery</button>`}
        ${!isNew && !mine && html`<p class="note-small" style="text-align:center">
          Only ${d.enteredByName} or the owner can change this entry.</p>`}
      </div>
    </div>
  </div>`;
}

/* ============================ tabs ============================ */

function DayTab({ summary, deliveries, settings, me, onAdd, onEdit, onToggle }) {
  return html`<div>
    <div class="pad"><button class="btn btn-primary" onClick=${onAdd}>${Icon.plus({ size: 18 })} Add delivery</button></div>
    ${deliveries.length === 0 && html`<p class="empty">No deliveries logged for this day yet.</p>`}
    ${["in", "out"].map((rk) => {
      const list = deliveries.filter((r) => r.route === rk);
      if (!list.length) return null;
      const cfg = settings.routes[rk];
      const sum = list.reduce((a, r) => a + r.amount, 0);
      return html`<section key=${rk} style="margin-bottom:8px">
        <div class="group-head">
          <div>
            <span class=${"name r-" + rk}>${cfg.label}</span>
            ${cfg.vehicle && html`<span class="crew">${cfg.vehicle}</span>`}
          </div>
          <span class="sum">${peso(sum)}</span>
        </div>
        <ul class="rows">
          ${list.map((r) => html`<${Row} key=${r.id} r=${r} me=${me} onEdit=${() => onEdit(r)} onToggle=${() => onToggle(r)} />`)}
        </ul>
      </section>`;
    })}
  </div>`;
}

function Row({ r, me, onEdit, onToggle }) {
  const qty = [r.round ? `${r.round} round` : null, r.slim ? `${r.slim} slim` : null].filter(Boolean).join(" · ");
  const back = (r.returnRound || 0) + (r.returnSlim || 0);
  const locked = !(me.role === "owner" || r.enteredBy === me.id);
  return html`<li class="row">
    <span class=${"stripe r-" + r.route} />
    <button class="body" onClick=${onEdit}>
      <div class="l1">
        <span class="client">${r.client}</span>
        <span class="amt">${r.amount > 0 ? peso(r.amount) : "pickup"}</span>
      </div>
      <div class="l2">
        <span class="addr">${r.address || "No address"}</span>
        <span class="qty">${qty || "—"}</span>
      </div>
      <div class="l3">
        <span>${r._pending ? "waiting to sync" : "logged by " + r.enteredByName}${locked && !r._pending ? " · view only" : ""}</span>
        ${back > 0 && html`<span class="back">${back} empties back</span>`}
      </div>
      ${r.note && html`<p class="note">${r.note}</p>`}
    </button>
    <button class=${"flag " + (r.amount === 0 ? "none" : r.status)} disabled=${r.amount === 0 || r._pending} onClick=${onToggle}>
      ${r.amount === 0 ? "—" : r.status === "paid" ? "Paid" : "Utang"}
    </button>
  </li>`;
}

function UtangTab({ data, onCollect, onEdit }) {
  if (!data) return html`<p class="empty">Loading…</p>`;
  return html`<div>
    <div class="stat-head utang">
      <div class="lbl">Total uncollected</div>
      <div class="big">${peso(data.total)}</div>
      <div class="sub">${data.count} deliver${data.count === 1 ? "y" : "ies"} · ${data.clients.length} client${data.clients.length === 1 ? "" : "s"}</div>
    </div>
    ${data.count === 0 && html`<p class="empty">Everything is collected. Nothing outstanding.</p>`}
    ${data.clients.map((g) => html`<section key=${g.clientId} style="margin-bottom:8px">
      <div class="group-head">
        <span class="name">${g.client}</span>
        <span class="sum" style="color:var(--utang)">${peso(g.total)}</span>
      </div>
      <ul class="rows">
        ${g.items.map((r) => html`<li key=${r.id} class="row">
          <span class=${"stripe r-" + r.route} />
          <button class="body" onClick=${() => onEdit(r)}>
            <div class="l1">
              <span class="client">${prettyDay(r.date)}</span>
              <span class="amt">${peso(r.amount)}</span>
            </div>
            <div class="l2"><span class="addr">
              ${[r.round ? r.round + " round" : "", r.slim ? r.slim + " slim" : ""].filter(Boolean).join(" · ")} · ${r.address || "No address"}
            </span></div>
          </button>
          <button class="flag paid" onClick=${() => onCollect(r)}>Collect</button>
        </li>`)}
      </ul>
    </section>`)}
  </div>`;
}

function JugsTab({ data, me, onSetOpening }) {
  const [editing, setEditing] = useState(null);
  const [r, setR] = useState(0);
  const [s, setS] = useState(0);
  if (!data) return html`<p class="empty">Loading…</p>`;

  return html`<div>
    <div class="stat-head jug">
      <div class="lbl">Containers still with clients</div>
      <div class="big">${data.totalOut}</div>
      <div class="sub">${data.round} round · ${data.slim} slim, delivered minus empties returned</div>
    </div>
    ${data.clients.length === 0 && html`<p class="empty">Every container is accounted for.</p>`}
    <ul>
      ${data.clients.map((c) => html`<li key=${c.clientId}>
        <div class="jug-row">
          <div class="who">
            <strong>${c.client}</strong>
            <small>${c.lastDate ? "Last delivery " + prettyDay(c.lastDate) : "Opening balance only"}</small>
          </div>
          <div class="counts">
            <div><span class=${c.round < 0 ? "neg" : ""}>${c.round}</span> <em>round</em></div>
            <div><span class=${c.slim < 0 ? "neg" : ""}>${c.slim}</span> <em>slim</em></div>
          </div>
          ${me.role === "owner" && html`<button class="icon-btn" style="color:var(--faint)"
            onClick=${() => {
              const open = editing === c.clientId;
              setEditing(open ? null : c.clientId);
              setR(c.openingRound); setS(c.openingSlim);
            }}>${Icon.box({ size: 18 })}</button>`}
        </div>
        ${me.role === "owner" && editing === c.clientId && html`<div class="staff-edit">
          <p class="note-small">Jugs ${c.client} already had before you started using this app</p>
          <div class="inline">
            <span style="font-size:12px;color:var(--muted)">Round</span>
            <input type="number" inputmode="numeric" value=${r} onInput=${(e) => setR(Number(e.target.value) || 0)} />
            <span style="font-size:12px;color:var(--muted)">Slim</span>
            <input type="number" inputmode="numeric" value=${s} onInput=${(e) => setS(Number(e.target.value) || 0)} />
            <button onClick=${() => { onSetOpening(c.clientId, r, s); setEditing(null); }}>Save</button>
          </div>
        </div>`}
      </li>`)}
    </ul>
    <p class="note-small pad">A negative number means more empties came back than this app recorded going out. Set an opening balance to fix that.</p>
  </div>`;
}

/* Quick ranges, so the common questions are one tap rather than two date pickers. */
function presetRange(key) {
  const t = today();
  const d = new Date(t + "T12:00:00");
  const iso = (x) => new Date(x.getTime() - x.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  switch (key) {
    case "today": return [t, t];
    case "week": { const s = new Date(d); s.setDate(d.getDate() - 6); return [iso(s), t]; }
    case "month": return [t.slice(0, 7) + "-01", t];
    case "last": {
      const first = new Date(d.getFullYear(), d.getMonth() - 1, 1);
      const last = new Date(d.getFullYear(), d.getMonth(), 0);
      return [iso(first), iso(last)];
    }
    case "year": return [t.slice(0, 4) + "-01-01", t];
    default: return [t, t];
  }
}

const PRESETS = [
  ["today", "Today"], ["week", "Last 7 days"], ["month", "This month"],
  ["last", "Last month"], ["year", "This year"],
];

function ReportTab({ settings }) {
  const initial = presetRange("month");
  const [from, setFrom] = useState(initial[0]);
  const [to, setTo] = useState(initial[1]);
  const [active, setActive] = useState("month");
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    setData(null);
    setErr("");
    api(`/api/report?from=${from}&to=${to}`)
      .then((d) => live && setData(d))
      .catch((e) => live && setErr(e.message));
    return () => { live = false; };
  }, [from, to]);

  function applyPreset(key) {
    const [a, b] = presetRange(key);
    setActive(key);
    setFrom(a);
    setTo(b);
  }

  const rangeLabel = from === to ? prettyDay(from) : `${prettyDay(from)} to ${prettyDay(to)}`;

  const controls = html`<div>
    <div class="chips">
      ${PRESETS.map(([k, label]) => html`<button key=${k} class=${"chip " + (active === k ? "on" : "")}
        onClick=${() => applyPreset(k)}>${label}</button>`)}
    </div>
    <div class="pair" style="margin-top:10px">
      <${Field} label="From">
        <input type="date" value=${from} max=${to}
          onInput=${(e) => { if (e.target.value) { setFrom(e.target.value); setActive(""); } }} />
      <//>
      <${Field} label="To">
        <input type="date" value=${to} min=${from}
          onInput=${(e) => { if (e.target.value) { setTo(e.target.value); setActive(""); } }} />
      <//>
    </div>
  </div>`;

  if (err) return html`<div class="pad">${controls}<p class="empty">${err}</p></div>`;
  if (!data) return html`<div class="pad">${controls}<p class="empty">Adding up the deliveries…</p></div>`;

  /* If the server sends a shape this screen does not know, say so plainly rather
     than throwing mid-render and leaving the owner staring at a blank tab. */
  if (!Array.isArray(data.byStaff) || !Array.isArray(data.topClients)) {
    return html`<div class="pad">${controls}
      <p class="empty">
        This screen is out of date with the server. Close the app completely and open it
        again to load the latest version.
      </p>
    </div>`;
  }

  const text = [
    `${settings.stationName}`,
    rangeLabel,
    `Total sales: ${peso(data.sales)}`,
    `Collected: ${peso(data.collected)}`,
    `Utang: ${peso(data.utang)}`,
    `Round: ${data.round}  Slim: ${data.slim}  Empties back: ${data.empties}`,
    `${settings.routes.in.label}: ${peso(data.byRoute.in.amount)}`,
    `${settings.routes.out.label}: ${peso(data.byRoute.out.amount)}`,
    `Deliveries: ${data.deliveries} over ${data.days} days`,
    `Average per delivery day: ${peso(data.perActiveDay)}`,
  ].join("\n");

  async function download() {
    const res = await fetch(`/api/export?from=${from}&to=${to}`, { headers: { Authorization: "Bearer " + getToken() } });
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `sales-${from}-to-${to}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(a.href);
  }

  return html`<div class="pad">
    ${controls}
    <p class="range-label">${rangeLabel}${data.span > 1 ? ` · ${data.span} days` : ""}</p>

    <ul class="list">
      <li><span class="k">Total sales</span><span class="v">${peso(data.sales)}</span></li>
      <li><span class="k">Collected</span><span class="v paid">${peso(data.collected)}</span></li>
      <li><span class="k">Still on utang</span><span class="v utang">${peso(data.utang)}</span></li>
      <li><span class="k">Round delivered</span><span class="v">${data.round}</span></li>
      <li><span class="k">Slim delivered</span><span class="v">${data.slim}</span></li>
      <li><span class="k">Empties returned</span><span class="v jug">${data.empties}</span></li>
      <li><span class="k">${settings.routes.in.label}</span><span class="v r-in">${peso(data.byRoute.in.amount)}</span></li>
      <li><span class="k">${settings.routes.out.label}</span><span class="v r-out">${peso(data.byRoute.out.amount)}</span></li>
      <li><span class="k">Deliveries</span><span class="v">${data.deliveries}</span></li>
      <li><span class="k">Days with deliveries</span><span class="v">${data.days}</span></li>
      <li><span class="k">Average per delivery day</span><span class="v">${peso(data.perActiveDay)}</span></li>
    </ul>

    ${data.deliveries === 0 && html`<p class="empty">No deliveries in this range.</p>`}

    ${data.byStaff.length > 0 && html`<div>
      <h3 class="sec">Logged by</h3>
      <ul class="list">${data.byStaff.map(([n, v]) => html`<li key=${n}><span class="k">${n}</span><span class="v">${peso(v)}</span></li>`)}</ul>
    </div>`}

    ${data.topClients.length > 0 && html`<div>
      <h3 class="sec">Biggest clients</h3>
      <ul class="list">${data.topClients.map(([n, v]) => html`<li key=${n}><span class="k">${n}</span><span class="v">${peso(v)}</span></li>`)}</ul>
    </div>`}

    <div style="display:grid;gap:10px;margin-top:22px">
      <button class="btn btn-quiet" onClick=${async () => {
        try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch {}
      }}>${Icon.copy({ size: 16 })} ${copied ? "Copied" : "Copy summary"}</button>
      <button class="btn btn-quiet" onClick=${download}>${Icon.down({ size: 16 })} Download this range as CSV</button>
    </div>
    <pre class="summary">${text}</pre>
  </div>`;
}

function SetupTab({ settings, me, onSettings, onToast }) {
  const [draft, setDraft] = useState(settings);
  const [staff, setStaff] = useState([]);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings);

  async function downloadDatabase() {
    setSaving(true);
    try {
      const res = await fetch("/api/backup/download", { headers: { Authorization: "Bearer " + getToken() } });
      if (!res.ok) throw new Error("The backup could not be prepared. Try again in a moment.");
      const blob = await res.blob();
      const named = /filename="(.+?)"/.exec(res.headers.get("Content-Disposition") || "");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = named ? named[1] : "station-backup.db";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(a.href);
      onToast("Backup downloaded. Copy it somewhere off the server.");
    } catch (e) {
      onToast(e.message);
    }
    setSaving(false);
  }

  const loadStaff = useCallback(() => { api("/api/staff").then(setStaff).catch(() => {}); }, []);
  useEffect(loadStaff, [loadStaff]);
  useEffect(() => setDraft(settings), [settings]);

  const setRoute = (rk, patch) => setDraft({ ...draft, routes: { ...draft.routes, [rk]: { ...draft.routes[rk], ...patch } } });

  async function act(fn) {
    try { await fn(); loadStaff(); } catch (e) { onToast(e.message); }
  }

  return html`<div class="pad">
    <h3 class="sec" style="margin-top:0">Staff and PINs</h3>
    <ul class="list">
      ${staff.map((s) => html`<${StaffItem} key=${s.id} s=${s} settings=${settings} isMe=${s.id === me.id}
        onUpdate=${(patch) => act(() => api(`/api/staff/${s.id}`, { method: "PATCH", body: patch }))}
        onRemove=${() => act(async () => {
          const out = await api(`/api/staff/${s.id}`, { method: "DELETE" });
          if (out.message) onToast(out.message);
        })} />`)}
    </ul>

    ${adding
      ? html`<${NewStaff} settings=${settings} onCancel=${() => setAdding(false)}
          onAdd=${(payload) => act(async () => { await api("/api/staff", { method: "POST", body: payload }); setAdding(false); })} />`
      : html`<button class="btn btn-quiet" style="margin-top:12px" onClick=${() => setAdding(true)}>
          ${Icon.person({ size: 16 })} Add driver or helper</button>`}

    <h3 class="sec">Station and prices</h3>
    <${Field} label="Station name">
      <input value=${draft.stationName} onInput=${(e) => setDraft({ ...draft, stationName: e.target.value })} />
    <//>

    ${["in", "out"].map((rk) => html`<div class="card" key=${rk}>
      <h4 style=${`color:var(--route-${rk});font-size:13px;font-weight:600`}>${draft.routes[rk].label}</h4>
      <${Field} label="Route name shown in the app">
        <input value=${draft.routes[rk].label} onInput=${(e) => setRoute(rk, { label: e.target.value })} />
      <//>
      <${Field} label="Vehicle or plate number">
        <input value=${draft.routes[rk].vehicle} onInput=${(e) => setRoute(rk, { vehicle: e.target.value })} />
      <//>
      <div class="pair" style="margin-top:14px">
        <${Field} label="Round price">
          <input type="number" inputmode="decimal" class="num" value=${draft.routes[rk].priceRound}
            onInput=${(e) => setRoute(rk, { priceRound: Number(e.target.value) || 0 })} />
        <//>
        <${Field} label="Slim price">
          <input type="number" inputmode="decimal" class="num" value=${draft.routes[rk].priceSlim}
            onInput=${(e) => setRoute(rk, { priceSlim: Number(e.target.value) || 0 })} />
        <//>
      </div>
      <p class="note-small">Starting prices only. Staff can still change the price on a single delivery.</p>
    </div>`)}

    <button class="btn btn-primary" style="margin-top:18px" disabled=${!dirty}
      onClick=${async () => { try { onSettings(await api("/api/settings", { method: "PUT", body: draft })); onToast("Settings saved."); } catch (e) { onToast(e.message); } }}>
      Save station settings
    </button>

    <p class="note-small">App version ${APP_VERSION}</p>

    <h3 class="sec">Backup</h3>
    <p class="note-small">
      Downloads every record — deliveries, clients, staff, container balances — as a single
      file. Keep a copy somewhere other than the server, so a lost server is not a lost business.
    </p>
    <button class="btn btn-quiet" style="margin-top:12px" disabled=${saving}
      onClick=${downloadDatabase}>
      ${Icon.down({ size: 16 })} ${saving ? "Preparing…" : "Download database"}
    </button>
  </div>`;
}

function StaffItem({ s, settings, isMe, onUpdate, onRemove }) {
  const [open, setOpen] = useState(false);
  const [pin, setPin] = useState("");
  const [name, setName] = useState(s.name);
  useEffect(() => setName(s.name), [s.name]);

  return html`<li class="staff-item" style="display:block;padding:0">
    <button onClick=${() => setOpen(!open)}>
      <span class="who">
        <strong>${s.name}${isMe ? " (you)" : ""}</strong>
        <small>${roleWord(s.role)}${s.route ? " · " + settings.routes[s.route].label : ""}${s.active ? "" : " · off the roster"}</small>
      </span>
      <span class="edit">${open ? "Close" : "Edit"}</span>
    </button>
    ${open && html`<div class="staff-edit">
      <${Field} label="Name">
        <input value=${name} onInput=${(e) => setName(e.target.value)} onBlur=${() => name.trim() && name !== s.name && onUpdate({ name: name.trim() })} />
      <//>
      ${s.role !== "owner" && html`<div>
        <div class="pair" style="margin-top:12px">
          ${["driver", "helper"].map((r) => html`<button key=${r} class=${"seg " + (s.role === r ? "on-dark" : "")}
            onClick=${() => onUpdate({ role: r })}>${roleWord(r)}</button>`)}
        </div>
        <div class="pair" style="margin-top:8px">
          ${["in", "out"].map((rk) => html`<button key=${rk} class=${"seg " + (s.route === rk ? "on-" + rk : "off-" + rk)}
            onClick=${() => onUpdate({ route: s.route === rk ? null : rk })}>${settings.routes[rk].label}</button>`)}
        </div>
      </div>`}
      <div class="inline">
        <input placeholder="New 4-digit PIN" inputmode="numeric" value=${pin}
          onInput=${(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))} />
        <button disabled=${pin.length < 4} onClick=${() => { onUpdate({ pin }); setPin(""); }}>Set PIN</button>
      </div>
      ${!isMe && html`<div style="display:grid;gap:8px;margin-top:12px">
        <button class="btn btn-quiet" onClick=${() => onUpdate({ active: !s.active })}>
          ${s.active ? "Take off the roster" : "Put back on the roster"}</button>
        <button class="btn btn-danger" onClick=${onRemove}>${Icon.trash({ size: 16 })} Remove from station</button>
      </div>`}
    </div>`}
  </li>`;
}

function NewStaff({ settings, onAdd, onCancel }) {
  const [name, setName] = useState("");
  const [role, setRole] = useState("driver");
  const [route, setRoute] = useState("in");
  const [pin, setPin] = useState("");
  const ok = name.trim() && pin.length >= 4;
  return html`<div class="card">
    <${Field} label="Name"><input value=${name} onInput=${(e) => setName(e.target.value)} /><//>
    <div class="pair" style="margin-top:12px">
      ${["driver", "helper"].map((r) => html`<button key=${r} class=${"seg " + (role === r ? "on-dark" : "")}
        onClick=${() => setRole(r)}>${roleWord(r)}</button>`)}
    </div>
    <div class="pair" style="margin-top:8px">
      ${["in", "out"].map((rk) => html`<button key=${rk} class=${"seg " + (route === rk ? "on-" + rk : "off-" + rk)}
        onClick=${() => setRoute(rk)}>${settings.routes[rk].label}</button>`)}
    </div>
    <${Field} label="4-digit PIN">
      <input class="num" inputmode="numeric" value=${pin} onInput=${(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))} />
    <//>
    <div class="pair" style="margin-top:16px">
      <button class="btn btn-quiet" onClick=${onCancel}>Cancel</button>
      <button class="btn btn-primary" disabled=${!ok} onClick=${() => onAdd({ name: name.trim(), role, route, pin })}>Add</button>
    </div>
  </div>`;
}

/* ============================ app ============================ */

function App() {
  const [phase, setPhase] = useState("boot"); // boot | setup | signin | ready
  const [stationName, setStationName] = useState("Water Station");
  const [me, setMe] = useState(null);
  const [settings, setSettings] = useState(null);

  const [day, setDay] = useState(today());
  const [tab, setTab] = useState("day");
  const [summary, setSummary] = useState(null);
  const [deliveries, setDeliveries] = useState([]);
  const [utang, setUtang] = useState(null);
  const [jugs, setJugs] = useState(null);
  const [clients, setClients] = useState([]);

  const [draft, setDraft] = useState(null);
  const [toast, setToast] = useState("");
  const [stale, setStale] = useState(false);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [queued, setQueued] = useState(readOutbox().length);
  const [busy, setBusy] = useState(false);

  const pendingRef = useRef([]);

  const say = useCallback((m) => { setToast(m); setTimeout(() => setToast(""), 4000); }, []);

  /* ---- boot ---- */
  useEffect(() => {
    (async () => {
      try {
        const status = await api("/api/status", { auth: false });
        setStationName(status.stationName);
        if (status.version && status.version !== APP_VERSION) setStale(true);
        if (status.needsSetup) return setPhase("setup");
        if (!getToken()) return setPhase("signin");
        const out = await api("/api/me");
        if (out.version && out.version !== APP_VERSION) setStale(true);
        setMe(out.staff);
        setSettings(out.settings);
        setPhase("ready");
      } catch {
        setPhase(getToken() ? "signin" : "signin");
      }
    })();
  }, []);

  /* ---- connection and queue ---- */
  useEffect(() => {
    const on = () => { setOffline(false); sync(); };
    const off = () => setOffline(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    const t = setInterval(() => { if (navigator.onLine && readOutbox().length) sync(); }, 20000);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); clearInterval(t); };
  }, []);

  const loadDay = useCallback(async (d) => {
    const out = await api(`/api/summary?date=${d}`);
    setSummary(out.summary);
    const stillPending = pendingRef.current.filter((p) => p.date === d && !out.deliveries.some((x) => x.id === p.id));
    setDeliveries([...out.deliveries, ...stillPending]);
  }, []);

  const loadSide = useCallback(async () => {
    const [u, j, c] = await Promise.all([api("/api/utang"), api("/api/jugs"), api("/api/clients")]);
    setUtang(u); setJugs(j); setClients(c);
  }, []);

  const sync = useCallback(async () => {
    if (phase !== "ready") return;
    setBusy(true);
    try {
      const sent = await flushOutbox();
      setQueued(readOutbox().length);
      if (sent) pendingRef.current = [];
      await Promise.all([loadDay(day), loadSide()]);
      setOffline(false);
    } catch (e) {
      if (e.status === 401) { setToken(null); setPhase("signin"); }
      else setOffline(!navigator.onLine);
    }
    setTimeout(() => setBusy(false), 350);
  }, [phase, day, loadDay, loadSide]);

  useEffect(() => { if (phase === "ready") sync(); }, [phase, day]);

  /* ---- actions ---- */

  function startNew() {
    const rk = me.route || "in";
    setDraft({
      __new: true, id: localId(), date: day, route: rk, client: "", address: "",
      round: 0, slim: 0, returnRound: 0, returnSlim: 0,
      priceRound: settings.routes[rk].priceRound, priceSlim: settings.routes[rk].priceSlim,
      status: "paid", note: "",
    });
  }

  async function saveDraft(d) {
    const isNew = !!d.__new;
    const payload = {
      id: d.id, date: d.date, route: d.route, client: d.client, address: d.address,
      round: d.round, slim: d.slim, returnRound: d.returnRound, returnSlim: d.returnSlim,
      priceRound: d.priceRound, priceSlim: d.priceSlim, status: d.status, note: d.note,
    };
    const path = isNew ? "/api/deliveries" : `/api/deliveries/${d.id}`;
    const method = isNew ? "POST" : "PATCH";
    try {
      await api(path, { method, body: payload });
      setDraft(null);
      await Promise.all([loadDay(day), loadSide()]);
    } catch (err) {
      if (err.status && err.status < 500) throw err; // the server said no, show why
      if (!isNew) throw new Error("You are offline, so this edit cannot be saved yet.");
      queueRequest({ path, method, body: payload });
      const optimistic = {
        ...payload, amount: d.round * d.priceRound + d.slim * d.priceSlim,
        clientId: null, enteredBy: me.id, enteredByName: me.name, _pending: true,
      };
      pendingRef.current = [...pendingRef.current, optimistic];
      setDeliveries((cur) => [...cur, optimistic]);
      setQueued(readOutbox().length);
      setOffline(true);
      setDraft(null);
      say("Saved on this phone. It will upload when you have signal.");
    }
  }

  async function removeDraft(id) {
    try {
      await api(`/api/deliveries/${id}`, { method: "DELETE" });
      setDraft(null);
      await Promise.all([loadDay(day), loadSide()]);
    } catch (e) { say(e.message); }
  }

  async function toggle(r) {
    try {
      await api(`/api/deliveries/${r.id}/settle`, { method: "POST", body: { status: r.status === "paid" ? "lend" : "paid" } });
      await Promise.all([loadDay(day), loadSide()]);
    } catch (e) { say(e.message); }
  }

  async function collect(r) {
    try {
      await api(`/api/deliveries/${r.id}/settle`, { method: "POST", body: { status: "paid" } });
      await Promise.all([loadDay(day), loadSide()]);
      say("Marked as collected.");
    } catch (e) { say(e.message); }
  }

  async function setOpening(clientId, round, slim) {
    try {
      await api(`/api/clients/${clientId}`, { method: "PATCH", body: { openingRound: round, openingSlim: slim } });
      await loadSide();
    } catch (e) { say(e.message); }
  }

  function signOut() {
    setToken(null);
    setMe(null);
    setTab("day");
    setPhase("signin");
  }

  /* A driver signing in on a phone the owner last used must not land on a tab
     that is hidden from them, which would render an empty screen. */
  useEffect(() => {
    if (me && me.role !== "owner" && (tab === "report" || tab === "setup")) setTab("day");
  }, [me, tab]);

  /* ---- screens ---- */

  if (phase === "boot") return html`<div class="boot"><span class="boot-drop" /> Loading the logbook</div>`;

  if (phase === "setup")
    return html`<${Setup} onDone=${(out) => { setToken(out.token); setMe(out.staff); setSettings(out.settings); setStationName(out.settings.stationName); setPhase("ready"); }} />`;

  if (phase === "signin" || !me || !settings)
    return html`<${SignIn} stationName=${stationName} onSignedIn=${(out) => {
      setToken(out.token); setMe(out.staff); setSettings(out.settings); setStationName(out.settings.stationName); setPhase("ready");
    }} />`;

  const isOwner = me.role === "owner";
  const tabs = isOwner
    ? [["day", "Deliveries"], ["utang", "Utang"], ["jugs", "Jugs"], ["report", "Report"], ["setup", "Setup"]]
    : [["day", "Deliveries"], ["utang", "Utang"], ["jugs", "Jugs"]];

  const s = summary || { collected: 0, utang: 0, round: 0, slim: 0, empties: 0, byRoute: { in: { jugs: 0, amount: 0 }, out: { jugs: 0, amount: 0 } } };

  return html`<div class="shell">
    <header class="top">
      <div class="top-row">
        <span style="color:#4aa8dd;display:flex">${Icon.drop({ size: 20 })}</span>
        <h1>${settings.stationName}</h1>
        <button class="icon-btn" onClick=${sync} aria-label="Refresh">${Icon.refresh({ size: 17, class: busy ? "spin" : "" })}</button>
        <button class="icon-btn" onClick=${signOut} aria-label="Sign out">${Icon.out({ size: 17 })}</button>
      </div>
      <p class="who">${me.name} · ${roleWord(me.role)}${me.route ? " · " + settings.routes[me.route].label : ""}</p>

      <div class="daynav">
        <button onClick=${() => setDay(shiftDay(day, -1))} aria-label="Previous day">${Icon.left()}</button>
        <div class="mid">
          <strong>${prettyDay(day)}</strong>
          <input type="date" value=${day} onInput=${(e) => e.target.value && setDay(e.target.value)} />
        </div>
        <button onClick=${() => setDay(shiftDay(day, 1))} aria-label="Next day">${Icon.right()}</button>
      </div>
      ${day !== today() && html`<button class="today-link" onClick=${() => setDay(today())}>Back to today</button>`}
    </header>

    <section class="band">
      <div class="band-top">
        <div>
          <div class="lbl">Collected today</div>
          <div class="big">${peso(s.collected)}</div>
        </div>
        <div style="text-align:right">
          <div class="lbl">On utang</div>
          <div class="mid-num">${peso(s.utang)}</div>
        </div>
      </div>
      <div class="band-facts">
        <span>Round <b>${s.round}</b></span>
        <span>Slim <b>${s.slim}</b></span>
        <span>Empties back <b>${s.empties}</b></span>
        <span class="r-in">${settings.routes.in.label} <b>${s.byRoute.in.jugs}</b> · ${peso(s.byRoute.in.amount)}</span>
        <span class="r-out">${settings.routes.out.label} <b>${s.byRoute.out.jugs}</b> · ${peso(s.byRoute.out.amount)}</span>
      </div>
    </section>

    ${stale && html`<div class="banner stale">
      <span>This device is running an older version of the app. Some screens will not work
      until it is updated.</span>
      <button onClick=${hardReload}>Update now</button>
    </div>`}
    ${offline && html`<p class="banner queue">No connection. Deliveries are saved on this phone and will upload automatically.</p>`}
    ${!offline && queued > 0 && html`<p class="banner queue">${queued} entr${queued === 1 ? "y" : "ies"} waiting to upload.</p>`}
    ${toast && html`<p class="banner info">${toast}</p>`}

    <nav class="tabs">
      ${tabs.map(([k, label]) => html`<button key=${k} class=${tab === k ? "on" : ""} onClick=${() => setTab(k)}>
        ${label}${k === "utang" && utang?.count ? html`<span class="pip">${utang.count}</span>` : null}
      </button>`)}
    </nav>

    ${tab === "day" && html`<${DayTab} summary=${s} deliveries=${deliveries} settings=${settings} me=${me}
      onAdd=${startNew} onEdit=${(r) => setDraft({ ...r })} onToggle=${toggle} />`}
    ${tab === "utang" && html`<${UtangTab} data=${utang} onCollect=${collect} onEdit=${(r) => setDraft({ ...r })} />`}
    ${tab === "jugs" && html`<${JugsTab} data=${jugs} me=${me} onSetOpening=${setOpening} />`}
    ${tab === "report" && isOwner && html`<${ReportTab} settings=${settings} />`}
    ${tab === "setup" && isOwner && html`<${SetupTab} settings=${settings} me=${me}
      onSettings=${(next) => setSettings(next)} onToast=${say} />`}

    ${draft && html`<${DeliverySheet} draft=${draft} settings=${settings} clients=${clients} jugs=${jugs} me=${me}
      onClose=${() => setDraft(null)} onSave=${saveDraft} onDelete=${removeDraft} />`}
  </div>`;
}

render(html`<${App} />`, document.getElementById("root"));
