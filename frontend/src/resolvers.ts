// Extension point for "how do I refine a pick to a specific element inside
// this artifact" — the picker itself has no built-in knowledge of any
// particular table or chart library. Each resolver gets first look at the
// click's full composedPath() (so it can see through shadow DOM/custom
// elements) and returns a refined { granularity, detail } if it recognizes
// something in that path, or null to let the next resolver (or the
// artifact's own baked-in granularity/detail) have a turn.
import { markUnder, partsPlotIn } from "./plotly-marks";
import { nodeIndexOf, plotOf, segmentsAt, traceAtPoint, type MapTrace, type NodeLayout } from "./traces";

export interface PickDetail {
  granularity: string;
  detail: string | null;
}

// `event` is the pointer event of the pick, when there is one: where the pointer is on an element, and the keys held, can change
// what is picked (see the Sankey resolver below).
export interface DetailResolver {
  name: string;
  resolve(path: EventTarget[], clickTarget: HTMLElement, event?: MouseEvent): PickDetail | null;
}

const resolvers: DetailResolver[] = [];

export function registerDetailResolver(resolver: DetailResolver): void {
  resolvers.push(resolver);
}

export function resolveDetail(path: EventTarget[], clickTarget: HTMLElement, event?: MouseEvent): PickDetail | null {
  for (const resolver of resolvers) {
    const result = resolver.resolve(path, clickTarget, event);
    if (result) return result;
  }
  return null;
}

function inPath(path: EventTarget[], candidate: Element | null): boolean {
  return candidate !== null && path.includes(candidate);
}

// A table header cell's name: the first piece of text in it. marimo's header also holds the dtype and the
// distinct-value count under the name, which would otherwise run into it ("Attributestrunique: 12").
export function headerName(cell: Element | null | undefined): string | null {
  if (!cell) return null;
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.trim();
    if (text) return text;
  }
  return cell.textContent?.trim() ?? null;
}

// A cell is recorded as "table row 32, column amount = 30". The row number is a position in what the table shows at pick
// time, counted from 0 over all its pages, so the value is recorded too: on replay it tells whether that position still
// holds the same cell (the table may have been sorted or filtered differently), and lets the cell be found elsewhere when
// it moved. "row 2, ..." counts on the page shown only: all cells up to 0.17.0, and one whose page cannot be read.
const MAX_CELL_TEXT = 60;

export function cellText(cell: Element): string {
  return (cell.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_CELL_TEXT);
}

export function cellDetail(row: number, column: string | null, value: string, firstRow: number | null): string {
  const place = firstRow === null ? `row ${row}` : `table row ${firstRow + row}`;
  const where = column ? `${place}, column ${column}` : place;
  return value ? `${where} = ${value}` : where;
}

// The position of the first row on the page a marimo table shows: its body holds the rows of one page only. 0 for a table
// without pages, null when the page cannot be read (the markup of the pager is marimo's own).
export function firstRowOfPage(table: Element): number | null {
  const root = table.getRootNode() as ShadowRoot;
  if (!root.host) return 0; // a marimo table and its pager have a shadow root of their own
  const shown = root.querySelector('[data-testid="page-select"]');
  if (!shown) return root.querySelector('[data-testid="next-page-button"]') ? null : 0;
  const page = Number(shown.textContent?.replace(/\D/g, ""));
  if (page === 1) return 0;
  const size = Array.from(root.querySelectorAll("button"))
    .map((button) => /^\s*(\d+) \/ page\s*$/.exec(button.textContent ?? ""))
    .find((found) => found !== null);
  return page > 1 && size ? (page - 1) * Number(size[1]) : null;
}

export interface CellRef {
  row: number;
  onPage: boolean; // whether the row is counted on the page that was shown, not over all pages
  column: string | null;
  value: string | null; // null in details recorded before the value was kept
}

export function parseCellDetail(detail: string): CellRef | null {
  const m = /^(table )?row (\d+)(?:, column (.*?))?(?: = ([\s\S]*))?$/.exec(detail);
  if (!m) return null;
  return { row: Number(m[2]), onPage: !m[1], column: m[3] ?? null, value: m[4] ?? null };
}

// Built in: plain HTML tables (mo.ui.table renders one inside its shadow
// root — composedPath is what lets us see it at all, see picker.ts).
registerDetailResolver({
  name: "html-table",
  resolve(path, clickTarget) {
    const td = clickTarget.closest("td");
    if (td && inPath(path, td)) {
      const tr = td.parentElement;
      const colIndex = tr ? Array.from(tr.children).indexOf(td) : -1;
      const table = td.closest("table");
      let columnName: string | null = null;
      if (table && colIndex >= 0) {
        const headerCell = table.querySelector("thead tr")?.children[colIndex];
        columnName = headerName(headerCell);
      }
      const tbody = tr?.parentElement;
      const rowIndex = tr && tbody ? Array.from(tbody.children).indexOf(tr) : -1;
      const firstRow = table && rowIndex >= 0 ? firstRowOfPage(table) : null;
      return { granularity: "cell", detail: cellDetail(rowIndex, columnName, cellText(td), firstRow) };
    }

    const th = clickTarget.closest("th");
    if (th && inPath(path, th)) {
      return { granularity: "column", detail: headerName(th) };
    }

    return null;
  },
});

// Built in: any SVG-rendered chart whose individual marks carry an
// aria-label — this is the accessibility hook most SVG charting libraries
// already emit for free. Vega-Lite/Altair does this by default (each mark
// gets an aria-label like "x: Register; y: 12.5"), which is exactly the
// kind of chart library a third party would plug in without ever touching
// this file. Any other SVG-based library that tags its marks the same way
// (aria-label, or a plain data-pw-detail attribute) gets picked up too.
registerDetailResolver({
  name: "svg-mark",
  resolve(path) {
    for (const node of path) {
      if (!(node instanceof Element)) continue;
      if (node.closest("svg") === null && node.tagName.toLowerCase() !== "svg") continue;
      const explicitDetail = node.getAttribute("data-pw-detail");
      if (explicitDetail) {
        return { granularity: node.getAttribute("data-pw-granularity") ?? "mark", detail: explicitDetail };
      }
      const ariaLabel = node.getAttribute("aria-label");
      if (ariaLabel && node.getAttribute("role") === "graphics-symbol") {
        return { granularity: "mark", detail: ariaLabel };
      }
    }
    return null;
  },
});

// Plotly Sankey (lcmaps): nodes and links are SVG elements carrying d3 data. A node is named by its label, a link by
// "source -> target (link label)", so the detail survives a redraw (indexes do not).
// A map that stores its traces (see traces.ts) also offers them where they end: the pointer over a trace's segment of the node
// where it ends picks the trace. Anywhere else on a node picks the node, and holding Alt picks the node itself everywhere.
interface SankeyDatum {
  index?: number;
  node?: { label?: string; pointNumber?: number } & NodeLayout;
  link?: { label?: string; source?: { index?: number; node?: { label?: string } }; target?: { index?: number; node?: { label?: string } } };
}

export function sankeyLinkDetail(d: SankeyDatum, labels: (i: number) => string): string | null {
  const l = d.link;
  if (!l || l.source?.index === undefined || l.target?.index === undefined) return null;
  return `${labels(l.source.index)} -> ${labels(l.target.index)} (${l.label ?? ""})`;
}

// The trace whose end segment is under the pointer on a node, or null. The pointer's height on the screen is turned into the map's
// pixels by the node's box (its top is the node's y0).
export function sankeyTraceAt(node: Element, datum: SankeyDatum, event: MouseEvent): MapTrace | null {
  const index = nodeIndexOf(datum);
  const layout = datum.node;
  if (index === null || !layout || typeof layout.y0 !== "number" || typeof layout.y1 !== "number") return null;
  const plot = plotOf(node);
  const segments = plot ? segmentsAt(plot, index, layout) : [];
  if (segments.length === 0) return null;
  const box = (node.querySelector?.("rect") ?? node).getBoundingClientRect();
  if (!(box.height > 0)) return null;
  const y = layout.y0 + ((event.clientY - box.top) * (layout.y1 - layout.y0)) / box.height;
  return traceAtPoint(segments, y);
}

registerDetailResolver({
  name: "plotly-sankey",
  resolve(path, _clickTarget, event) {
    for (const node of path) {
      if (!(node instanceof Element)) continue;
      const datum = (node as unknown as { __data__?: SankeyDatum }).__data__;
      if (!datum) continue;
      if (node.classList.contains("sankey-node") && datum.node?.label !== undefined) {
        const trace = event && !event.altKey ? sankeyTraceAt(node, datum, event) : null;
        if (trace) return { granularity: "trace", detail: trace.name };
        return { granularity: "node", detail: datum.node.label };
      }
      if (node.classList.contains("sankey-link")) {
        const svg = node.closest("svg");
        const nodes = Array.from(svg?.querySelectorAll("g.sankey-node") ?? []);
        const labels = (i: number) =>
          String((nodes.find((n) => (n as unknown as { __data__: SankeyDatum }).__data__?.index === i) as unknown as { __data__: SankeyDatum } | undefined)?.__data__?.node?.label ?? i);
        const detail = sankeyLinkDetail(datum, labels);
        if (detail) return { granularity: "link", detail };
      }
    }
    return null;
  },
});

// Plotly charts that are not a Sankey: a legend entry, a bar, a tile of a heatmap or a line of a WebGL trace has no element of its own
// to pick (the chart's drag layer covers them), so the part under the pointer is found by geometry (see plotly-marks.ts).
registerDetailResolver({
  name: "plotly-parts",
  resolve(path, _clickTarget, event) {
    const plot = event ? partsPlotIn(path) : null;
    const mark = plot && event ? markUnder(plot, event) : null;
    return mark ? { granularity: mark.granularity, detail: mark.detail } : null;
  },
});
