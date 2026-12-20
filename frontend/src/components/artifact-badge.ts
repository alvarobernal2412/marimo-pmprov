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

const MISSING = "pw-artifact-badge--missing";

/** The names the page holds, per panel model; null when the panel does not host names (host_names), so no chip is marked. */
function presentNames(model: { get(key: string): unknown }): Set<string> | null {
  return model.get("host_names") ? new Set(parseHostMap(model.get("artifact_map")).map((e) => e.name)) : null;
}

/**
 * Marks, in place, the anchor chips under `roots` whose name is not shown by any cell that has run in this kernel (only while the model hosts names; an anchor with
 * no name is never marked). Nothing is rebuilt, so scroll position and a card being edited stay as they are.
 */
export function refreshBadges(model: { get(key: string): unknown }, roots: ParentNode[]): void {
  const present = presentNames(model);
  for (const root of roots) {
    root.querySelectorAll<HTMLElement>(".pw-artifact-badge").forEach((el) => {
      const name = el.dataset.artifactName ?? "";
      const missing = present !== null && name !== "" && !present.has(name);
      const text = missing ? `${labelOf(name)} · not shown now` : (el.dataset.badgeText ?? "");
      if (el.textContent !== text) el.textContent = text; // only a real change, so a watcher on these roots settles
      if (missing) el.classList.add(MISSING);
      else el.classList.remove(MISSING);
    });
  }
}

export function artifactBadge(ref: ArtifactRefJson): HTMLElement {
  const el = document.createElement("span");
  el.className = "pw-artifact-badge";
  const label = GRANULARITY_LABEL[ref.granularity] ?? ref.granularity;
  el.textContent = ref.detail
    ? `${labelOf(ref.artifactName)} · ${label}: ${shownDetail(ref.granularity, ref.detail)}`
    : `${labelOf(ref.artifactName)} · ${label}`;
  if (ref.detail && ref.granularity === "trace") el.title = ref.detail; // the whole name of a trace shown shortened
  el.dataset.artifactId = ref.artifactId;
  el.dataset.artifactName = ref.artifactName ?? "";
  el.dataset.badgeText = el.textContent;
  return el;
}
