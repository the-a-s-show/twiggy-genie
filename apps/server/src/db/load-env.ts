/**
 * Load apps/server/.env by path, so db scripts work from any directory
 * (e.g. `npx tsx apps/server/src/db/seed.ts` from the repo root).
 * Variables already set in the environment win.
 */
import { config } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.env"), quiet: true });
