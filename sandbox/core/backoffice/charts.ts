// The dashboard's charts: inline SVG, drawn on the server. One series each, in
// the brand's accent; hover shows each bar's value (SVG <title>), and every
// chart has its numbers as a table beside it (details), so nothing depends on
// color or on the mouse.
import { escape } from "../http.ts";

export interface Point {
  label: string;
  value: number;
  /** The text of the hover and of the table's first column. */
  title: string;
}

/** Vertical bars from a zero baseline, with a light grid of 4 lines. */
export function barChart(points: Point[], options: { height?: number; ariaLabel: string; formatValue: (value: number) => string; labelEvery?: number }): string {
  const width = 720;
  const height = options.height ?? 200;
  const left = 44;
  const bottom = 22;
  const top = 8;
  const plotHeight = height - bottom - top;
  const max = niceMax(Math.max(1, ...points.map((point) => point.value)));
  const step = (width - left) / Math.max(1, points.length);
  const barWidth = Math.max(2, step - 2); // 2px gap between bars
  const every = options.labelEvery ?? Math.ceil(points.length / 12);
  const grid = [0.25, 0.5, 0.75, 1].map((fraction) => {
    const y = top + plotHeight - plotHeight * fraction;
    return `<line class="grid-line" x1="${left}" x2="${width}" y1="${y}" y2="${y}"/><text x="${left - 6}" y="${y + 4}" text-anchor="end">${escape(options.formatValue(max * fraction))}</text>`;
  }).join("");
  const bars = points.map((point, index) => {
    const barHeight = point.value === 0 ? 0 : Math.max(1, (point.value / max) * plotHeight);
    const x = left + index * step + 1;
    const y = top + plotHeight - barHeight;
    const r = Math.min(4, barWidth / 2, barHeight);
    // Rounded at the data end only, square on the baseline.
    const path = barHeight === 0 ? "" : `M${x},${top + plotHeight}V${y + r}Q${x},${y} ${x + r},${y}H${x + barWidth - r}Q${x + barWidth},${y} ${x + barWidth},${y + r}V${top + plotHeight}Z`;
    const label = index % every === 0 ? `<text x="${x + barWidth / 2}" y="${height - 6}" text-anchor="middle">${escape(point.label)}</text>` : "";
    // The hit target is the whole column, taller than the bar.
    return `<g><title>${escape(`${point.title}: ${options.formatValue(point.value)}`)}</title><rect x="${x}" y="${top}" width="${barWidth}" height="${plotHeight}" fill="transparent"/>${path ? `<path class="bar" d="${path}"/>` : ""}${label}</g>`;
  }).join("");
  return `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(options.ariaLabel)}">${grid}<line class="axis" x1="${left}" x2="${width}" y1="${top + plotHeight}" y2="${top + plotHeight}"/>${bars}</svg>`;
}

/** A ranked list with a bar for each value, labels and numbers in text color. */
export function rankList(items: { name: string; value: number }[], formatValue: (value: number) => string, empty: string): string {
  if (items.length === 0) return `<p class="muted">${escape(empty)}</p>`;
  const max = Math.max(1, ...items.map((item) => item.value));
  return `<ol class="bars">${items.map((item) => `<li><span class="name" title="${escape(item.name)}">${escape(item.name)}</span><span class="num">${escape(formatValue(item.value))}</span><svg class="track" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect class="fill" width="${((item.value / max) * 100).toFixed(1)}" height="6"/></svg></li>`).join("")}</ol>`;
}

/** The numbers of a chart as a table, folded. */
export function dataTable(summary: string, headers: [string, string], points: Point[], formatValue: (value: number) => string): string {
  return `<details><summary class="muted">${escape(summary)}</summary><div class="table-wrap"><table><thead><tr><th>${escape(headers[0])}</th><th class="num">${escape(headers[1])}</th></tr></thead><tbody>${points.map((point) => `<tr><td>${escape(point.title)}</td><td class="num">${escape(formatValue(point.value))}</td></tr>`).join("")}</tbody></table></div></details>`;
}

function niceMax(value: number): number {
  const power = 10 ** Math.floor(Math.log10(value));
  for (const factor of [1, 2, 2.5, 5, 10]) if (value <= factor * power) return factor * power;
  return 10 * power;
}
