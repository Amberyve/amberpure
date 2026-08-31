# Water Station Log

A delivery and sales logbook for a water refilling station with two delivery vehicles.
Your drivers and helpers log deliveries from their phones; everything is recorded on your
own server, and only you see prices, reports and staff settings.

Everything runs from one folder. There is no build step and no third-party service.

---

## What it does

- **Two routes.** Within Leganes and Outside Leganes, each with its own default price for
  round and slim containers. Staff can still change a price on a single delivery, for the
  trips that go out at ₱40 instead of ₱35.
- **Paid or utang.** Every delivery is marked as paid on the day or lent. The Utang tab
  lists everything uncollected, grouped by client, with a Collect button.
- **Container tracking.** Each delivery records both the water going out and the empty
  jugs coming back. The Jugs tab shows who is still holding your containers.
- **Pickup-only entries.** Zero water, some empties: saves at ₱0 with no utang.
- **Four staff logins.** Two drivers, two helpers, each with their own PIN. Every entry is
  stamped with who logged it.
- **Owner reports over any date range.** Tap Today, Last 7 days, This month, Last month or
  This year, or pick your own From and To dates. Shows sales, collected versus utang,
  containers out, empties back, a split by route, sales per staff member, biggest clients,
  average per delivery day, and a CSV download for the same range.
- **One-tap backup.** The owner can download the entire database to their own phone or
  laptop from the Setup tab.
- **Works with no signal.** If a driver logs a delivery in a dead zone, it is saved on the
  phone and uploaded automatically once they are back in range.

---

## Setting it up

### 1. Install Node.js

You need **Node.js 22.5 or newer** — the app uses the database engine built into Node, so
there is nothing else to install. Get it from <https://nodejs.org> and pick the LTS build.

Check it worked by opening Terminal (Mac) or Command Prompt (Windows) and typing:

```
node -v
```

You should see something like `v22.22.2`.

### 2. Start the server

Put this folder on the computer that stays at the station, then run:

```
cd water-station-log
npm start
```

You will see:

```
  Water station server running
  On this computer   http://localhost:4000
  On the same wifi   http://192.168.1.24:4000
```

Write down that second address. That is the one your staff will use.

### 3. Create your owner account

Open the first address in a browser on that computer. It will ask for your station name,
your name, and a 4-digit PIN. **This PIN unlocks prices, reports and staff settings, so
keep it to yourself.**

### 4. Add your drivers and helpers

Go to **Setup → Add driver or helper**. For each person set:

- their name,
- driver or helper,
- which car they normally ride (this becomes their default route when logging),
- a 4-digit PIN.

Give each person their own PIN. Do not share one.

### 5. Put it on their phones

On each staff phone, connected to the same wifi, open the `http://192.168.x.x:4000`
address. Then:

- **Android (Chrome):** menu → *Add to Home screen*
- **iPhone (Safari):** share button → *Add to Home Screen*

It now opens like a normal app, full screen, with its own icon. They tap their name, enter
their PIN, and stay signed in for 30 days.

---

## Using it day to day

**Logging a delivery.** Tap *Add delivery*. Pick the route, type the client name (past
clients auto-complete and fill in their address), count the round and slim containers with
the + and − buttons, count any empties picked up, then mark Paid or Utang. The running
total shows at the bottom before saving.

**Collecting an utang.** Utang tab → find the client → *Collect*. It moves to paid and the
day's collected total goes up.

**Chasing containers.** Jugs tab shows every client holding your jugs, most first. If a
client already had jugs before you started using this app, you can set their opening
balance there (owner only).

**Checking the day.** The band at the top always shows collected, utang, containers out,
empties back, and the split between the two cars. Use the arrows to look at any past day.

**Checking any period.** Report tab → tap a quick range or set your own From and To dates.
Every figure below updates. For a day-by-day breakdown, use *Download this range as CSV*,
which opens in Excel or Google Sheets with one row per delivery.

---

## Letting staff use it away from the station

By default the app only works on the station's wifi, which is fine if drivers log their
deliveries when they get back. If you want them logging from the road, you have three
options, cheapest first:

1. **Log offline, sync at the station.** Change nothing. Drivers open the app on the route
   with no signal, log everything, and it uploads by itself when they return to the wifi.
   This is how the app is built to work and costs nothing.
2. **A tunnel from your station computer.** A service like Cloudflare Tunnel or Tailscale
   gives your station computer a private address reachable from anywhere. The computer
   still holds your data.
3. **A small cloud server.** Any ₱250–500/month VPS running Node 22 will do. Copy the
   folder up, run `npm start` behind a process manager, and put it behind HTTPS.

If you expose the app beyond your own wifi, **serve it over HTTPS** and set a session
secret so tokens survive restarts:

```
SESSION_SECRET="a-long-random-string-you-invent" PORT=4000 npm start
```

---

## Backing up

Everything lives in one file: `server/data/station.db`. Deliveries, clients, staff,
container balances, the audit log — all of it.

**From your phone (owner only).** Setup tab → **Download database**. This is the one that
matters if the app is hosted somewhere: it pulls the whole file off the server and onto
your own device. Do it weekly and keep the copies somewhere else — Google Drive, a USB
stick, anywhere that is not the server.

Drivers and helpers cannot see this button, and the server refuses the request even if
someone tries the address directly.

**From the station computer.**

```
npm run backup
```

That writes a dated copy into `backups/`. Both methods use SQLite's own backup, so they
are safe to run while staff are logging deliveries.

**To restore.** Stop the server, put the backup file at `server/data/station.db`, delete
any `station.db-wal` or `station.db-shm` files sitting next to it, then start the server
again. Everything comes back exactly as it was.

---

## If a screen looks blank or broken after an update

The app checks its own version against the server's on every start. If they differ you get
a red bar at the top with an **Update now** button — tap it. That clears the stored code
and reloads, which a normal refresh does not do.

If you ever need to force it by hand:

- **On a computer:** hold Shift and click reload, or press `Ctrl+Shift+R` (`Cmd+Shift+R` on
  a Mac). A plain reload is not enough — browsers reuse saved code without asking.
- **On a phone:** swipe the app fully closed and open it again.

You can check which version a device is running at the bottom of the Setup tab.

## Checking it still works

```
npm test
```

That starts a throwaway server, exercises the whole API — logins, permissions, deliveries,
utang collection, container maths, reports, CSV export — and prints a pass/fail list. It
does not touch your real database.

There is a second test that drives the actual screens in a headless browser. It needs two
extra tools first:

```
npm install
npx esbuild web/app.js --bundle --format=iife --outfile=/tmp/app.bundle.js
node test-ui.mjs
```

---

## What is in the folder

```
server/
  server.js   the web server and routing
  api.js      every endpoint, and who is allowed to call it
  db.js       database tables
  auth.js     PIN hashing and sign-in tokens
  data/       your database lives here — this is the folder to back up
web/
  index.html  the page shell
  app.js      the whole phone app
  styles.css  styling
  sw.js       makes it open with no signal
  vendor/     Preact, bundled in so nothing loads from the internet
test.mjs      server tests
test-ui.mjs   screen tests
backup.mjs    database backup
```

---

## A note on security

PINs are hashed with scrypt, never stored in plain text, and sign-in slows down after
eight wrong tries. Drivers and helpers cannot see reports, change prices, manage staff, or
edit entries someone else logged. Every action is written to an audit log you can read.

That said, this is built for honest accountability between you and your staff on your own
network. It is not built to survive a determined attacker. Do not put it on the open
internet without HTTPS, and do not reuse a PIN you use for anything financial.
