// Shared by every chart: text that follows the Comfort text size, and plain words for the numbers.
type Vals = (number | null | undefined)[];

/** 1 at normal text size, larger when the visitor picks bigger text. */
export const textScale = () => ({ large: 1.2, xl: 1.4 })[document.documentElement.dataset.text ?? ""] ?? 1;
export const chartFont = () => `${Math.round(12 * textScale())}px Digits, 'Atkinson Hyperlegible', system-ui, sans-serif`;

/** Average, lowest and highest of a list, skipping gaps. Null if there is nothing to read. */
export function stats(vals: Vals) {
  let lo = -1, hi = -1, sum = 0, n = 0;
  vals.forEach((v, i) => {
    if (v == null) return;
    sum += v; n++;
    if (lo < 0 || v < vals[lo]!) lo = i;
    if (hi < 0 || v > vals[hi]!) hi = i;
  });
  return n ? { avg: sum / n, lo, hi } : null;
}

/** Fill a <table>. The first column is the row's name. */
export function fillTable(t: HTMLElement, head: string[], rows: string[][]) {
  const line = (cells: string[], header: boolean) => {
    const tr = document.createElement("tr");
    cells.forEach((c) => { const e = document.createElement(header ? "th" : "td"); if (header) (e as HTMLTableCellElement).scope = "col"; e.textContent = c; tr.append(e); });
    return tr;
  };
  t.replaceChildren(line(head, true), ...rows.map((r) => line(r, false)));
}
