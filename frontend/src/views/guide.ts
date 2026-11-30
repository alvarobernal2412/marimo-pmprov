// The panel of the guided tutorial (mode "guide"). The notebook decides which stop the student is on and says so in the synced
// `guide` trait; this view only shows it: the stops as a timeline, the road to the next control, the pop-up of a stop when it is
// reached, and the annotations found so far.
import type { AnnotationJson, ProvenanceTreeJson } from "../types";
import { collectAnnotations } from "../annotations";
import { tagChip } from "../components/tag-chip";
import {
  allReached,
  annotationsFound,
  pinWords,
  popupPages,
  reachedLabel,
  sectionOpen,
  stopGroups,
  stopRows,
  type GuideJson,
  type GuideOpen,
  type GuideRef,
  type StopRow,
} from "../guide-state";
import { highlightTargets, refsOnPage } from "../highlight";
import { openPopup } from "../guide-popup";
import { showRoad } from "../road";

interface AnyModel {
  get(key: string): unknown;
}

// Client-side state kept on the model object, so that it lasts across re-renders and is shared by the two copies of the panel
// marimo mounts.
interface GuideNav {
  _pwGuideRoad?: boolean; // "Light the road" is on
  _pwGuideToken?: number; // the last reach token seen
  _pwGuidePopup?: (() => void) | null; // closes the open pop-up
  _pwGuidePopupLast?: boolean; // the open pop-up shows its last page (the Continue button)
  _pwGuideRoadKey?: string; // what the road lights now
  _pwGuideUndoRoad?: (() => void) | null;
  _pwGuideActive?: string; // the annotation of "Annotations found" last clicked
  _pwGuideLine?: string; // the line under "Annotations found"
  _pwGuideOpen?: GuideOpen; // which sections are open (see sectionOpen for the defaults)
  _pwGuideMounts?: number; // copies of the panel mounted now
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// renderGuide rebuilds the panel, so the element that had keyboard focus is gone. Each control that can hold focus carries a key;
// after a draw the one with the key that was focused before gets focus back.
function focusKey(container: HTMLElement): string | null {
  const root = container.getRootNode() as Document | ShadowRoot;
  const active = root.activeElement;
  return active && container.contains(active) ? (active as HTMLElement).dataset?.pwFocus ?? null : null;
}

function restoreFocus(container: HTMLElement, key: string | null): void {
  if (!key) return;
  for (const node of Array.from(container.querySelectorAll<HTMLElement>("[data-pw-focus]"))) {
    if (node.dataset.pwFocus === key) {
      node.focus();
      return;
    }
  }
}

function guideOf(model: AnyModel): GuideJson | null {
  const guide = model.get("guide") as GuideJson | undefined;
  return guide && Array.isArray(guide.stops) ? guide : null;
}

// Lights the road to what the guide says is next, or to the Continue button of the pop-up on its last page. Done again only when
// that changes, so that the glow does not restart on every draw of the panel.
function updateRoad(model: AnyModel): void {
  const nav = model as unknown as GuideNav;
  const guide = guideOf(model);
  const on = nav._pwGuideRoad !== false;
  let targets: GuideRef[] = [];
  if (on && nav._pwGuidePopup) {
    if (nav._pwGuidePopupLast) targets = [{ control: "continue" }];
  } else if (on && guide && "targets" in guide.next) {
    targets = guide.next.targets ?? [];
  }
  const key = `${nav._pwGuidePopup ? "popup" : "road"}:${JSON.stringify(targets)}`;
  if (key === nav._pwGuideRoadKey) return;
  nav._pwGuideRoadKey = key;
  nav._pwGuideUndoRoad?.();
  nav._pwGuideUndoRoad = targets.length > 0 ? showRoad(targets) : null;
}

/**
 * Counts a mounted copy of the panel and returns its teardown. The road and the pop-up are shared by the copies, so they go when
 * the last copy is taken off the page (the panel's cell re-ran, or the widget was closed).
 */
export function mountGuide(model: AnyModel): () => void {
  const nav = model as unknown as GuideNav;
  nav._pwGuideMounts = (nav._pwGuideMounts ?? 0) + 1;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    nav._pwGuideMounts = Math.max(0, (nav._pwGuideMounts ?? 1) - 1);
    if (nav._pwGuideMounts === 0) stopGuide(model);
  };
}

/** Takes the road and the pop-up off the page (the panel left guide mode). */
export function stopGuide(model: AnyModel): void {
  const nav = model as unknown as GuideNav;
  nav._pwGuidePopup?.();
  nav._pwGuidePopup = null;
  nav._pwGuideUndoRoad?.();
  nav._pwGuideUndoRoad = null;
  nav._pwGuideRoadKey = undefined;
}

function openReached(model: AnyModel, guide: GuideJson, byId: Map<string, AnnotationJson>): void {
  const nav = model as unknown as GuideNav;
  const stop = (guide.reached as { stop?: number }).stop;
  if (typeof stop !== "number" || !guide.stops[stop]) return;
  nav._pwGuideLine = "";
  nav._pwGuideActive = undefined;
  nav._pwGuidePopupLast = false;
  nav._pwGuidePopup = openPopup(
    popupPages(guide, byId),
    guide.stops[stop].title,
    stop + 1,
    () => {
      nav._pwGuidePopup = null;
      nav._pwGuidePopupLast = false;
      updateRoad(model);
    },
    {
      last: stop === guide.stops.length - 1,
      onPage: (lastPage) => {
        nav._pwGuidePopupLast = lastPage;
        updateRoad(model);
      },
    },
  );
}

export function renderGuide(container: HTMLElement, model: AnyModel): void {
  const nav = model as unknown as GuideNav;
  const focused = focusKey(container);
  container.innerHTML = "";
  container.classList.add("pw-guide");
  const guide = guideOf(model);
  if (!guide) {
    updateRoad(model);
    return;
  }
  const tree = model.get("tree") as ProvenanceTreeJson | undefined;
  const byId = new Map<string, AnnotationJson>();
  if (tree?.nodes) for (const row of collectAnnotations(model, tree)) byId.set(row.annotation.annotationId, row.annotation);

  // A new reach token opens the pop-up of that stop. The first draw only takes note of the token, so that a reload does not
  // show the pop-up of a stop reached before it again.
  const token = (guide.reached as { token?: number }).token ?? 0;
  if (nav._pwGuideToken === undefined) nav._pwGuideToken = token;
  else if (token !== nav._pwGuideToken) {
    nav._pwGuideToken = token;
    openReached(model, guide, byId);
  }
  updateRoad(model);

  const road = nav._pwGuideRoad !== false;
  const total = guide.stops.length;

  const head = el("div", "pw-guide-head");
  head.appendChild(el("div", "pw-guide-title", guide.title));
  head.appendChild(el("div", "pw-guide-sub", `${Math.min(guide.current, total)} of ${total} stops reached`));
  container.appendChild(head);

  const toggle = el("label", "pw-guide-toggle");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.dataset.pwFocus = "road";
  box.checked = road;
  box.addEventListener("change", () => {
    nav._pwGuideRoad = box.checked;
    updateRoad(model);
    renderGuide(container, model);
  });
  toggle.appendChild(box);
  toggle.appendChild(document.createTextNode(" Light the road (highlight the next control)"));
  container.appendChild(toggle);

  const toggleSection = (section: keyof GuideOpen) => {
    nav._pwGuideOpen = { ...nav._pwGuideOpen, [section]: !sectionOpen(nav._pwGuideOpen, section) };
    renderGuide(container, model);
  };
  // A header that folds what is under it.
  const header = (section: keyof GuideOpen, className: string, text: string): HTMLButtonElement => {
    const open = sectionOpen(nav._pwGuideOpen, section);
    const button = el("button", className);
    button.type = "button";
    button.dataset.pwFocus = `section:${section}`;
    button.setAttribute("aria-expanded", String(open));
    const chevron = el("span", "pw-guide-chevron", open ? "▾" : "▸");
    chevron.setAttribute("aria-hidden", "true");
    button.appendChild(chevron);
    button.appendChild(el("span", "pw-guide-fold-text", text));
    button.addEventListener("click", () => toggleSection(section));
    return button;
  };

  const timeline = el("div", "pw-guide-section");
  timeline.appendChild(header("timeline", "pw-guide-fold pw-guide-fold-title", "Timeline"));
  if (sectionOpen(nav._pwGuideOpen, "timeline")) {
    const groups = stopGroups(stopRows(guide));
    const stops = el("ol", "pw-guide-stops");
    const addStop = (row: StopRow) => {
      const item = el("li", `pw-guide-stop pw-guide-${row.state}`);
      item.appendChild(el("span", "pw-guide-mark", row.state === "done" ? "✓" : String(row.index + 1)));
      item.appendChild(el("span", "pw-guide-stop-title", row.title));
      if (row.state === "current") {
        const goal = el("div", "pw-guide-goal", row.goal);
        const label = "label" in guide.next ? guide.next.label : "";
        if (road && label) goal.appendChild(el("div", "pw-guide-next", `Next: ${label}`));
        item.appendChild(goal);
      }
      stops.appendChild(item);
    };
    if (groups.reached.length > 0) {
      const reachedOpen = sectionOpen(nav._pwGuideOpen, "reached");
      const row = el("li", "pw-guide-stop pw-guide-done pw-guide-reached-row");
      row.appendChild(el("span", "pw-guide-mark", "✓"));
      row.appendChild(header("reached", "pw-guide-fold pw-guide-fold-reached", reachedLabel(groups.reached.length)));
      stops.appendChild(row);
      if (reachedOpen) groups.reached.forEach(addStop);
    }
    if (groups.current) addStop(groups.current);
    groups.later.forEach(addStop);
    timeline.appendChild(stops);
  }
  container.appendChild(timeline);

  if (allReached(guide)) container.appendChild(el("div", "pw-guide-msg pw-guide-msg-done", "You reached every stop."));
  if (guide.message) {
    const message = el("div", "pw-guide-msg", guide.message);
    message.setAttribute("role", "status");
    container.appendChild(message);
  }

  const found = annotationsFound(guide, byId);
  const annotations = el("div", "pw-guide-section pw-guide-annotations");
  annotations.appendChild(header("annotations", "pw-guide-fold pw-guide-fold-title", `Annotations found (${found.length})`));
  if (sectionOpen(nav._pwGuideOpen, "annotations")) {
    if (found.length === 0) {
      annotations.appendChild(
        el(
          "span",
          "pw-guide-sub",
          "Annotations appear here as you reach the stops. Click one to point at what it is about on the map you have drawn.",
        ),
      );
    }
    for (const { stop, annotation } of found) {
      const card = el("button", "pw-guide-note");
      card.type = "button";
      card.dataset.pwFocus = `annotation:${annotation.annotationId}`;
      if (nav._pwGuideActive === annotation.annotationId) card.classList.add("pw-guide-note-active");
      const tags = el("span", "pw-guide-note-tags");
      annotation.tags.forEach((tag) => tags.appendChild(tagChip(tag)));
      tags.appendChild(el("span", "pw-guide-stop-chip", `stop ${stop + 1}`));
      card.appendChild(tags);
      card.appendChild(el("span", "pw-guide-note-text", annotation.note || annotation.title));
      const words = pinWords(annotation);
      if (words) card.appendChild(el("span", "pw-guide-pin", `◎ ${words}`));
      card.addEventListener("click", () => {
        nav._pwGuideActive = annotation.annotationId;
        // Only the pins on the page are marked: a pin of another map would leave the whole map marked.
        const refs = annotation.artifacts ?? [];
        const onPage = refsOnPage(refs);
        if (refs.length > 0 && onPage.length === 0) {
          nav._pwGuideLine = `Not on this map: ${words} is on the map of stop ${stop + 1}.`;
        } else {
          nav._pwGuideLine = "";
          highlightTargets(onPage);
        }
        renderGuide(container, model);
      });
      annotations.appendChild(card);
    }
    const line = el("div", "pw-guide-line", nav._pwGuideLine ?? "");
    line.setAttribute("role", "status");
    annotations.appendChild(line);
  }
  container.appendChild(annotations);

  const foot = el("div", "pw-guide-foot");
  const counts = guide.counts ?? { steps: 0, detours: 0 };
  foot.appendChild(document.createTextNode("Your analysis is recorded as usual: "));
  foot.appendChild(el("b", "", String(counts.steps)));
  foot.appendChild(document.createTextNode(" steps, "));
  foot.appendChild(el("b", "", String(counts.detours)));
  foot.appendChild(document.createTextNode(" off the road."));
  container.appendChild(foot);
  restoreFocus(container, focused);
}
