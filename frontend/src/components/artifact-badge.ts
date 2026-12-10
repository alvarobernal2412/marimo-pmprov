import { labelOf, parseHostMap } from "../host-tags";
import type { ArtifactRefJson } from "../types";
import { shownDetail } from "../traces";

export const GRANULARITY_LABEL: Record<string, string> = {
  dataset: "Whole dataset",
  column: "Column",
  row_subset: "Row subset",
  cell: "Cell",
  chart_selection: "Chart selection",
};

// The names the page holds right now, set only when the panel hosts names (host_names); null otherwise, and then no chip is marked.
let presentNames: Set<string> | null = null;

/** Called with the panel's model before the lists draw and on every change of `host_names` or `artifact_map`. */
export function syncPresentNames(model: { get(key: string): unknown }): void {
  presentNames = model.get("host_names") ? new Set(parseHostMap(model.get("artifact_map")).map((e) => e.name)) : null;
}

/** An anchor whose name is not on the page (only while names are hosted); an anchor with no name is never missing. */
export function isMissing(name: string | null | undefined): boolean {
  return presentNames !== null && !!name && !presentNames.has(name);
}

export function artifactBadge(ref: ArtifactRefJson): HTMLElement {
  const el = document.createElement("span");
  el.className = "pw-artifact-badge";
  if (isMissing(ref.artifactName)) {
    el.className += " pw-artifact-badge--missing";
    el.textContent = `${labelOf(ref.artifactName)} · not found`;
    el.dataset.artifactId = ref.artifactId;
    return el;
  }
  const label = GRANULARITY_LABEL[ref.granularity] ?? ref.granularity;
  el.textContent = ref.detail
    ? `${labelOf(ref.artifactName)} · ${label}: ${shownDetail(ref.granularity, ref.detail)}`
    : `${labelOf(ref.artifactName)} · ${label}`;
  if (ref.detail && ref.granularity === "trace") el.title = ref.detail; // the whole name of a trace shown shortened
  el.dataset.artifactId = ref.artifactId;
  return el;
}
