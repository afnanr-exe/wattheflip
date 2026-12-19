// Copy the small JSON files the forecaster writes into the site's public folder.
import { mkdirSync, copyFileSync, existsSync } from "node:fs";

const out = "public/data/forecaster";
mkdirSync(out, { recursive: true });
for (const f of ["latest.json", "scoreboard.json"]) {
  const src = `data/forecaster/${f}`;
  if (existsSync(src)) copyFileSync(src, `${out}/${f}`);
  else console.warn(`missing ${src} (page will show "no forecast yet")`);
}
