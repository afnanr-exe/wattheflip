// Copy the small JSON files the forecaster writes into the site's public folder.
import { mkdirSync, copyFileSync, existsSync } from "node:fs";

const files = {
  forecaster: ["latest.json", "scoreboard.json"],
  tracker: ["latest.json", "monthly.json"],
};
for (const [dir, names] of Object.entries(files)) {
  const out = `public/data/${dir}`;
  mkdirSync(out, { recursive: true });
  for (const f of names) {
    const src = `data/${dir}/${f}`;
    if (existsSync(src)) copyFileSync(src, `${out}/${f}`);
    else console.warn(`missing ${src} (page will show "no data yet")`);
  }
}
