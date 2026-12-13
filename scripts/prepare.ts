// Rebuilds public/data/days/*.json and index.json from data/raw.
//
//   pnpm days
//
// The Sync button does this for you after each sync; see scripts/prepare-days.ts.

import { prepareDays } from "./prepare-days";

try {
  prepareDays();
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
