// Copy the small JSON files the forecaster writes into the site's public folder.
import { mkdirSync, copyFileSync, existsSync } from "node:fs";

const files = {
  besthour: ["latest.json", "picks.json"],
  forecaster: ["latest.json", "scoreboard.json"],
  tracker: ["latest.json", "monthly.json", "mix.json"],
};
// The year-long test results live next to the models.
mkdirSync("public/data/forecaster", { recursive: true });
for (const k of ["wind", "solar"]) {
  const src = `data/forecaster/models/${k}_backtest.json`;
  if (existsSync(src)) copyFileSync(src, `public/data/forecaster/backtest_${k}.json`);
}
for (const [dir, names] of Object.entries(files)) {
  const out = `public/data/${dir}`;
  mkdirSync(out, { recursive: true });
  for (const f of names) {
    const src = `data/${dir}/${f}`;
    if (existsSync(src)) copyFileSync(src, `${out}/${f}`);
    else console.warn(`missing ${src} (page will show "no data yet")`);
  }
}
