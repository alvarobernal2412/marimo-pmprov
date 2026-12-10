// A host that names the notebook's tables and charts (ProvenancePanel(host_names=True)) sends them in the `artifact_map` trait.
// This puts on those page elements the same data-pw-* tags show_table writes, so the picker, the gutter "+", "Jump to anchor"
// and chart capture work on them unchanged. A key is `<name>` or `<name>#<8 hex>` (a drifting name); the analyst sees the part before `#`.

export type HostEntry = {
  name: string;
  label: string;
  kind: "table" | "chart";
  cell: string;
  objectId: string | null;
  chartIndex: number | null;
  artifactId: string;
};

const isStr = (v: unknown): v is string => typeof v === "string";

export function parseHostMap(raw: unknown): HostEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: HostEntry[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r !== "object") continue;
    const { name, label, kind, cell, objectId, chartIndex, artifactId } = r;
    if (!isStr(name) || name === "" || !isStr(artifactId) || artifactId === "" || !isStr(cell)) continue;
    if (kind !== "table" && kind !== "chart") continue;
    if (objectId != null && !isStr(objectId)) continue;
    if (chartIndex != null && !(typeof chartIndex === "number" && Number.isInteger(chartIndex) && chartIndex >= 0)) continue;
    out.push({ name, label: isStr(label) ? label : labelOf(name), kind, cell, objectId: objectId ?? null, chartIndex: chartIndex ?? null, artifactId });
  }
  return out;
}

/** The name as the analyst reads it: the part before the first `#`. */
export function labelOf(name: string): string {
  const at = name.indexOf("#");
  return at < 0 ? name : name.slice(0, at);
}

const quoted = (s: string) => s.replace(/[\\"]/g, "\\$&");

export function locate(doc: ParentNode, entry: HostEntry): Element | null {
  if (entry.objectId) return doc.querySelector(`marimo-ui-element[object-id="${quoted(entry.objectId)}"]`);
  if (entry.kind !== "chart" || entry.chartIndex == null) return null;
  const output = doc.querySelector(`[id="output-${quoted(entry.cell)}"]`);
  if (!output) return null;
  return plainCharts(output)[entry.chartIndex] ?? null;
}

const CHART_CANDIDATES = "marimo-vega, marimo-plotly, marimo-mime-renderer, iframe, .vega-embed";

function keptChart(el: Element, output: Element): boolean {
  if (el.closest("marimo-ui-element")) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === "marimo-mime-renderer") return /vegalite|plotly/.test(el.getAttribute("data-mime") ?? "");
  if (tag === "iframe") return (el.getAttribute("srcdoc") ?? "").includes("plotly");
  if (el.classList.contains("vega-embed") && tag !== "marimo-vega") {
    // no double count: a vega-embed inside another chart element is that chart
    for (let up = el.parentElement; up && up !== output; up = up.parentElement) {
      const t = up.tagName.toLowerCase();
      if (t === "marimo-vega" || t === "marimo-mime-renderer" || (up.matches(CHART_CANDIDATES) && keptChart(up, output))) return false;
    }
  }
  return true;
}

/**
 * The plain charts of a cell output, in page order: marimo-vega, marimo-plotly, a marimo-mime-renderer showing vega-lite or plotly,
 * an iframe whose srcdoc holds plotly, and a bare .vega-embed. Outside any marimo-ui-element.
 * Keep identical to moprov's `_CHART` / `_page_charts` (moprov/env/artifacts.py): both sides count the same way.
 */
export function plainCharts(output: Element): Element[] {
  return [...output.querySelectorAll(CHART_CANDIDATES)].filter((el) => keptChart(el, output));
}

const ATTRS = ["data-pw-artifact-id", "data-pw-artifact-name", "data-pw-granularity", "data-pw-host"];

/** Tag what the map names; returns how many elements changed. Idempotent. */
export function applyHostTags(doc: ParentNode, entries: HostEntry[]): number {
  let changed = 0;
  const tagged = new Set<Element>();
  for (const entry of entries) {
    const el = locate(doc, entry);
    if (!el) continue;
    const owner = el.closest(".pw-annotatable");
    if (owner && !owner.hasAttribute("data-pw-host")) continue; // a show_table wrapper wins
    tagged.add(el);
    const want: Record<string, string> = {
      "data-pw-artifact-id": entry.artifactId,
      "data-pw-artifact-name": entry.name,
      "data-pw-granularity": entry.kind === "table" ? "dataset" : "chart_selection",
      "data-pw-host": "1",
    };
    let touched = false;
    if (!el.classList.contains("pw-annotatable")) {
      el.classList.add("pw-annotatable");
      touched = true;
    }
    for (const [attr, value] of Object.entries(want)) {
      if (el.getAttribute(attr) !== value) {
        el.setAttribute(attr, value);
        touched = true;
      }
    }
    if (touched) changed += 1;
  }
  for (const el of [...doc.querySelectorAll("[data-pw-host]")]) {
    if (tagged.has(el)) continue;
    el.classList.remove("pw-annotatable");
    for (const attr of ATTRS) el.removeAttribute(attr);
    changed += 1;
  }
  return changed;
}

type HostModel = { get(key: string): unknown; on(event: string, callback: () => void): void };

/** Keep the page's tags in step with the map: on every change, and every second (marimo redraws outputs). Returns a stop function. */
export function armHostTags(model: HostModel, doc: ParentNode, panelRoot: HTMLElement, everyMs = 1000): () => void {
  const update = () => {
    if (!model.get("host_names")) return;
    applyHostTags(doc, parseHostMap(model.get("artifact_map")));
  };
  update();
  model.on("change:artifact_map", update);
  const timer = window.setInterval(() => {
    if (!panelRoot.isConnected) return window.clearInterval(timer);
    update();
  }, everyMs);
  return () => window.clearInterval(timer);
}
