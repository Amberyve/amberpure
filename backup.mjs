/* Copies the database into backups/. Run with: npm run backup
   Safe to run while the server is running. */
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { snapshotTo, dbPath, db } from "./server/db.js";

const here = dirname(fileURLToPath(import.meta.url));
if (!existsSync(dbPath)) {
  console.error("No database yet at " + dbPath + ". Start the app and log something first.");
  process.exit(1);
}
const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
const dest = join(here, "backups", `station-${stamp}.db`);
await snapshotTo(dest);
db.close();
console.log("Backup written to " + dest);
