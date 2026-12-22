// node --test tests/besthour.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { cents, cheapest, cleanest, hourStart, windows, type Hour } from "../src/scripts/besthour-core.ts";

const at = (day: string, h: number, plan: "tou" | "ulo" | "tiered") => cents(hourStart(day, h), plan);

test("Time-of-Use, winter weekday (Tue Dec 22)", () => {
  assert.deepEqual([0, 6, 7, 10, 11, 16, 17, 18, 19, 23].map((h) => at("2026-12-22", h, "tou")),
    [9.1, 9.1, 18.9, 18.9, 14.6, 14.6, 18.9, 18.9, 9.1, 9.1]);
});
test("Ultra-Low Overnight, weekday", () => {
  assert.deepEqual([0, 6, 7, 15, 16, 20, 21, 22, 23].map((h) => at("2026-12-22", h, "ulo")),
    [3.7, 3.7, 14.6, 14.6, 37.7, 37.7, 14.6, 14.6, 3.7]);
});
test("weekends and OEB holidays are off-peak all day", () => {
  for (const d of ["2026-12-26", "2026-12-25", "2026-12-28", "2027-01-01"]) {
    assert.equal(at(d, 8, "tou"), 9.1, d);
    assert.equal(at(d, 17, "ulo"), 9.1, d);
  }
});
test("no price once the saved prices expire", () => assert.equal(at("2027-05-01", 12, "tou"), null));
test("summer clock: IESO hour 0 is 1 a.m. in Toronto", () => {
  assert.equal(new Date(hourStart("2027-07-05", 0)).toLocaleString("en-CA", { timeZone: "America/Toronto", hour: "2-digit", hourCycle: "h23" }), "01");
});

const day: Hour[] = Array.from({ length: 24 }, (_, h) => ({ start: hourStart("2026-12-22", h), share: h >= 12 && h < 15 ? 0.1 : h >= 20 && h < 23 ? 0.15 : 0.3 }));
test("cleanest and cheapest can disagree", () => {
  const ws = windows(day, 3, "tou");
  assert.equal(cleanest(ws)!.from, hourStart("2026-12-22", 12));
  const c = cheapest(ws)!;
  assert.equal(c.from, hourStart("2026-12-22", 20));
  assert.ok(Math.abs(c.cents! - 9.1) < 1e-9);
});
test("too few hours left means no window", () => assert.equal(cleanest(windows(day.slice(22), 3, "tou")), undefined));
test("overnight price can run past midnight before tomorrow's plan is out", () => {
  const next = [24, 25].map((h) => ({ start: hourStart("2026-12-22", h), share: null }));
  const c = cheapest(windows([...day.slice(15), ...next], 3, "ulo"))!;
  assert.equal(c.from, hourStart("2026-12-22", 23));
  assert.ok(Math.abs(c.cents! - 3.7) < 1e-9);
  assert.equal(c.share, null);
});
