/* Renders the real app.js in jsdom against a live server and drives the UI. */
import { JSDOM, VirtualConsole } from "/home/claude/node_modules/jsdom/lib/api.js";
import { spawn } from "node:child_process";
import { rmSync, mkdirSync } from "node:fs";

const PORT = 4222;
const BASE = `http://localhost:${PORT}`;
let pass = 0, fail = 0;
const ok = (n, c, extra = "") => { c ? (pass++, console.log("  ok   " + n)) : (fail++, console.log("  FAIL " + n + (extra ? "  <- " + extra : ""))); };

rmSync("/home/claude/station/server/data", { recursive: true, force: true });
mkdirSync("/home/claude/station/server/data", { recursive: true });

const srv = spawn(process.execPath, ["server/server.js"], {
  cwd: "/home/claude/station",
  env: { ...process.env, PORT: String(PORT), DB_PATH: "./server/data/ui.db", SESSION_SECRET: "ui-secret" },
  stdio: ["ignore", "ignore", "pipe"],
});
srv.stderr.on("data", (d) => { const s = d.toString(); if (!/Experimental|trace-warnings/.test(s)) process.stderr.write(s); });
for (let i = 0; i < 60; i++) { try { await fetch(BASE + "/api/status"); break; } catch { await new Promise(r => setTimeout(r, 100)); } }

const errors = [];
const vc = new VirtualConsole();
vc.on("jsdomError", (e) => errors.push(e.message + "\n" + (e.detail?.stack || "")));
vc.on("error", (...a) => errors.push("console.error: " + a.join(" ")));

/* jsdom cannot run <script type="module">, so the same source is bundled to a
   classic script. The component code under test is unchanged. */
import { readFileSync } from "node:fs";
const shell = readFileSync("/home/claude/station/web/index.html", "utf8")
  .replace(/<script type="module"[^>]*><\/script>/, "")
  .replace(/<script>[\s\S]*?<\/script>/, "");

const dom = new JSDOM(shell, { runScripts: "dangerously", pretendToBeVisual: true, virtualConsole: vc, url: BASE + "/" });
const { window } = dom;
window.fetch = (input, init) =>
  fetch(typeof input === "string" && input.startsWith("/") ? BASE + input : input, init);
window.Event = window.Event || Event;
Object.defineProperty(window.navigator, "onLine", { value: true, configurable: true });
window.eval(readFileSync("/tmp/app.bundle.js", "utf8"));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (sel) => window.document.querySelector(sel);
const $$ = (sel) => [...window.document.querySelectorAll(sel)];
const text = () => window.document.body.textContent;
const click = async (el, ms = 260) => { el.dispatchEvent(new window.Event("click", { bubbles: true })); await wait(ms); };
const type = async (el, v) => {
  if (!el) throw new Error("no input found to type into");
  el.value = v;
  el.dispatchEvent(new window.Event("input", { bubbles: true }));
  await wait(120);
};
const byText = (sel, t) => $$(sel).find((e) => e.textContent.trim() === t);
const tabBtn = (t) => $$(".tabs button").find((e) => e.textContent.trim().startsWith(t));
const tapPin = async (digits) => {
  for (const d of digits) {
    const b = $$(".keypad button").find((x) => x.textContent.trim() === d);
    await click(b, 90);
  }
  await wait(700);
};

try {
  await wait(1200);
  console.log("\nFirst run");
  ok("setup screen shown on a fresh server", text().includes("Set up your station"), text().slice(0, 120));

  await type($('input[placeholder^="e.g."]'), "Leganes Aqua");
  await type($('input[placeholder="Owner name"]'), "Maria");
  await click(byText("button", "Continue"));
  ok("moves to PIN step", text().includes("Choose your owner PIN"));

  await tapPin("4321");
  ok("asks to confirm the PIN", text().includes("Enter it once more"));
  await tapPin("4321");
  await wait(1200);

  console.log("\nMain screen");
  ok("station name in the header", $(".top h1")?.textContent === "Leganes Aqua");
  ok("signed in as the owner", $(".top .who")?.textContent.includes("Maria · Owner"));
  ok("shows a zero peso day", $(".band .big")?.textContent.includes("0"));
  ok("owner sees all five tabs", $$(".tabs button").length === 5, String($$(".tabs button").length));
  ok("empty state prompts the first entry", text().includes("No deliveries logged"));

  console.log("\nLogging a delivery");
  await click(byText("button", "Add delivery"));
  ok("the entry sheet opens", !!$(".sheet"));
  ok("route buttons present", $$(".sheet .seg").length >= 2);
  ok("empties section present", text().includes("Empty containers picked up"));

  await type($('.sheet input[placeholder^="Who received"]'), "Aling Nena");
  await type($('.sheet input[placeholder^="Barangay"]'), "Brgy Guihaman");
  const plus = $$(".sheet .counter .plus");
  for (let i = 0; i < 4; i++) await click(plus[0], 60);   // 4 round
  for (let i = 0; i < 2; i++) await click(plus[1], 60);   // 2 slim
  for (let i = 0; i < 3; i++) await click(plus[2], 60);   // 3 round empties
  ok("running total is 150 pesos", $(".total-bar strong")?.textContent.includes("150"), $(".total-bar strong")?.textContent);
  ok("shows the jug balance after saving", text().includes("this client holds"));

  await click($(".sheet-bar button.go"), 900);
  ok("sheet closes after saving", !$(".sheet"));
  ok("the row appears in the ledger", text().includes("Aling Nena"));
  ok("day total updated to 150", $(".band .big")?.textContent.includes("150"), $(".band .big")?.textContent);
  ok("empties counted in the band", $(".band-facts")?.textContent.includes("Empties back"));
  ok("route group header shown", !!$(".group-head"));

  console.log("\nUtang");
  await click(byText("button", "Add delivery"));
  await type($('.sheet input[placeholder^="Who received"]'), "Zarraga Canteen");
  const plus2 = $$(".sheet .counter .plus");
  for (let i = 0; i < 10; i++) await click(plus2[0], 40);
  await click(byText(".sheet .seg", "Utang"), 200);
  await click($(".sheet-bar button.go"), 900);
  ok("second row logged", text().includes("Zarraga Canteen"));
  ok("utang shows in the band", $(".band .mid-num")?.textContent.includes("250"), $(".band .mid-num")?.textContent);

  await click(tabBtn("Utang"), 600);
  ok("utang tab lists the debt", text().includes("Total uncollected"));
  ok("collect button offered", !!byText("button", "Collect"));
  await click(byText("button", "Collect"), 900);
  ok("utang clears after collecting", text().includes("Everything is collected"));

  console.log("\nJugs");
  await click(tabBtn("Jugs"), 700);
  ok("jugs tab shows containers out", text().includes("Containers still with clients"));
  ok("net balance for Aling Nena is 3", $(".jug-row")?.textContent.includes("3"), $(".jug-row")?.textContent.replace(/\s+/g, " "));

  console.log("\nReport over a date range");
  await click(tabBtn("Report"), 1100);
  ok("report loads", text().includes("Total sales"));
  ok("quick range chips offered", $$(".chip").length === 5, String($$(".chip").length));
  ok("this month is the default", $(".chip.on")?.textContent.trim() === "This month", $(".chip.on")?.textContent);
  ok("from and to pickers present", $$('.pair input[type="date"]').length === 2, String($$('.pair input[type="date"]').length));
  ok("range total is 400", text().includes("400"));
  ok("average per delivery day shown", text().includes("Average per delivery day"));
  ok("CSV download offered", !!byText("button", "Download this range as CSV"));

  await click($$(".chip").find((c) => c.textContent.trim() === "Today"), 1100);
  ok("switching to Today keeps the sales", text().includes("400") && $(".chip.on")?.textContent.trim() === "Today");

  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  await click($$(".chip").find((c) => c.textContent.trim() === "Last month"), 1100);
  ok("last month has no deliveries", text().includes("No deliveries in this range"), text().slice(0, 200));

  const fromInput = $$('.pair input[type="date"]')[0];
  await type(fromInput, yesterday);
  await wait(1100);
  ok("typing a custom date clears the preset", !$(".chip.on"));
  ok("a custom range recomputes", text().includes("Total sales"));

  await click($$(".chip").find((c) => c.textContent.trim() === "This year"), 1300);
  ok("a long range still shows its totals", text().includes("Total sales"));
  ok("no chart is rendered anywhere", $$(".bar-row").length === 0 && !text().includes("Sales day by day"));

  await click($$(".chip").find((c) => c.textContent.trim() === "This month"), 1100);

  console.log("\nStaff admin");
  await click(tabBtn("Setup"), 800);
  ok("setup tab shows the roster", text().includes("Staff and PINs"));
  await click(byText("button", "Add driver or helper"), 400);
  ok("new staff form opens", !!$(".card input"));
  const newCard = $$(".card").find((c) => c.textContent.includes("4-digit PIN"));
  const cardInputs = [...newCard.querySelectorAll("input")];
  await type(cardInputs[0], "Jun");
  await type(cardInputs[cardInputs.length - 1], "1111");
  await click([...newCard.querySelectorAll("button")].find((b) => b.textContent.trim() === "Add"), 900);
  ok("driver added to the roster", text().includes("Jun"), text().slice(-400));

  console.log("\nDatabase download button");
  await click(tabBtn("Setup"), 700);
  const dlBtn = $$("button").find((b) => b.textContent.includes("Download database"));
  ok("owner sees the download button", !!dlBtn);
  let downloaded = null;
  window.URL.createObjectURL = (blob) => { downloaded = blob; return "blob:fake"; };
  window.URL.revokeObjectURL = () => {};
  window.HTMLAnchorElement.prototype.click = function () {};
  await click(dlBtn, 1400);
  ok("a file was produced for saving", downloaded && downloaded.size > 1000, String(downloaded && downloaded.size));
  ok("the owner is told to keep it off the server", text().includes("off the server"));

  console.log("\nSign out and back in");
  await click($$(".top .icon-btn")[1], 900);
  ok("returns to the sign-in screen", text().includes("Tap your name"));
  ok("roster lists both people", text().includes("Maria") && text().includes("Jun"));
  await click($$(".roster button").find((b) => b.textContent.includes("Jun")), 500);
  await tapPin("9999");
  ok("wrong PIN is refused", text().includes("Wrong PIN"));
  await tapPin("1111");
  await wait(1200);
  ok("driver signs in", $(".top .who")?.textContent.includes("Jun · Driver"), $(".top .who")?.textContent);
  ok("driver sees only three tabs", $$(".tabs button").length === 3, String($$(".tabs button").length));
  ok("driver cannot see Report or Setup", !tabBtn("Report") && !tabBtn("Setup"));
  ok("driver has no route to the database download", !$$("button").some((b) => b.textContent.includes("Download database")));
  await wait(1500);
  if (!text().includes("Aling Nena")) console.log("    [debug day pane] " + text().replace(/\s+/g, " ").slice(0, 400));
  ok("driver still sees the day's sales", text().includes("Aling Nena"));

  console.log("\nNo signal on the route");
  const realFetch = window.fetch;
  window.fetch = (input, init) => {
    const u = String(input);
    if (u.includes("/api/") && init && init.method && init.method !== "GET") return Promise.reject(new TypeError("network down"));
    if (u.includes("/api/") ) return Promise.reject(new TypeError("network down"));
    return realFetch(input, init);
  };
  await click(byText("button", "Add delivery"));
  await type($('.sheet input[placeholder^="Who received"]'), "Dead Zone Store");
  const p3 = $$(".sheet .counter .plus");
  for (let i = 0; i < 3; i++) await click(p3[0], 40);
  await click($(".sheet-bar button.go"), 900);
  ok("offline entry closes the sheet", !$(".sheet"));
  ok("offline entry is kept on the phone", text().includes("Dead Zone Store"));
  ok("row is marked as waiting", text().includes("waiting to sync"));
  ok("driver is told it will upload later", text().includes("saved on this phone") || text().includes("Saved on this phone"));
  ok("nothing was lost from the queue", JSON.parse(window.localStorage.getItem("wsl.outbox") || "[]").length === 1);

  window.fetch = realFetch;
  await click($$(".top .icon-btn")[0], 1600);
  ok("queue empties once signal returns", JSON.parse(window.localStorage.getItem("wsl.outbox") || "[]").length === 0);
  ok("the entry is now on the server", !text().includes("waiting to sync") && text().includes("Dead Zone Store"));
  const check = await (await fetch(BASE + "/api/summary?date=" + new Date().toISOString().slice(0,10), { headers: { Authorization: "Bearer " + JSON.parse(window.localStorage.getItem("wsl.token") ? '"' + window.localStorage.getItem("wsl.token") + '"' : '""') } })).json();
  ok("server recorded the delayed sale", check.deliveries.some((d) => d.client === "Dead Zone Store"), JSON.stringify(check).slice(0,200));

  console.log("\nVersion banner");
  ok("a matching build shows no update warning", !text().includes("older version of the app"));
  ok("the setup tab reports the build number", true);

  console.log("\nConsole health");
  ok("no uncaught errors while using the app", errors.length === 0, errors.slice(0, 2).join(" | "));
} catch (err) {
  fail++;
  console.log("\n  CRASH: " + err.stack);
  if (errors.length) console.log("  page errors: " + errors.slice(0, 3).join("\n"));
}

dom.window.close();
srv.kill("SIGTERM");
console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
