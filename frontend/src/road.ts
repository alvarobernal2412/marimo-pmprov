// The road of the guided tutorial: a glow on the control the student should use next, with a small "next" tag above it. The
// control is a pin on an artifact (a column of the event log is a TH) or an element of the notebook marked `data-pw-guide`.
// The marks are set inline: the elements live in the notebook, outside the widget's shadow root, so the widget's stylesheet does
// not reach them. The tag is placed on document.body and is put again from the control's box whenever the page scrolls or
// resizes, on each look of the watch and a few times a second (a notebook that lays out again sends no event);
// it is hidden when the control is not on screen.

import type { GuideRef } from "./guide-state";
import { intersectBoxes, isArtifactRef, type Box } from "./guide-state";
import { findTargets, inTree } from "./highlight";
import { locateAll } from "./locators";

const ROAD = "#D99A1C";
const ROAD_SOFT = "rgba(217,154,28,.22)";
const LOOK_EVERY_MS = 200;
const GIVE_UP_MS = 6000;
const WATCH_MS = 1000; // the notebook draws a cell again when it re-runs: the marked control is then looked for again
const RETRY_MS = 2000; // after the first 6 s, a road with nothing lit keeps looking this often for as long as it lives

// What is drawn on the page: marimo keeps copies that are not shown (a tab that is not open, the other copy of the sidebar).
function drawn(found: HTMLElement[]): HTMLElement[] {
  const shown = found.filter((el) => el.getClientRects().length > 0);
  return shown.length > 0 ? shown : found;
}

function controls(name: string): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (const el of inTree(document)) if (el.dataset?.pwGuide === name) found.push(el);
  return found;
}

// The elements a ref points at. A pin that cannot be found, or one drawn in SVG (where an outline does not show), lights the
// whole artifact instead.
function locate(ref: GuideRef): HTMLElement[] {
  if (!isArtifactRef(ref)) return controls(ref.control);
  return findTargets([ref.artifactName]).flatMap((root) => {
    if (!ref.detail) return [root];
    const pinned = locateAll(root, ref.granularity, ref.detail).filter((el): el is HTMLElement => el instanceof HTMLElement);
    return pinned.length > 0 ? pinned : [root];
  });
}

// The part of the element that is on screen: inside the window and inside every scroll box (overflow other than visible) it
// sits in. Null when none of it shows.
function onScreen(el: HTMLElement): Box | null {
  let box: Box | null = el.getBoundingClientRect();
  box = intersectBoxes(box, { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight });
  for (let up = el.parentElement; box && up; up = up.parentElement) {
    const style = getComputedStyle(up);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    box = intersectBoxes(box, up.getBoundingClientRect());
  }
  return box;
}

function glow(el: HTMLElement): () => void {
  const previous = { outline: el.style.outline, outlineOffset: el.style.outlineOffset, boxShadow: el.style.boxShadow };
  // A cell of a table (a sticky column header) sits in a scroll box that clips what is drawn outside it: its glow goes inside.
  const inside = el.tagName === "TH" || el.tagName === "TD";
  const rest = inside ? `inset 0 0 0 3px ${ROAD}, inset 0 0 0 7px ${ROAD_SOFT}` : `0 0 0 8px ${ROAD_SOFT}`;
  const wide = inside ? `inset 0 0 0 3px ${ROAD}, inset 0 0 0 4px ${ROAD_SOFT}` : "0 0 0 12px transparent";
  if (!inside) {
    el.style.outline = `3px solid ${ROAD}`;
    el.style.outlineOffset = "2px";
  }
  el.style.boxShadow = rest;
  let animation: Animation | null = null;
  if (matchMedia("(prefers-reduced-motion: no-preference)").matches && typeof el.animate === "function") {
    animation = el.animate([{ boxShadow: rest }, { boxShadow: wide }, { boxShadow: rest }], {
      duration: 1800,
      easing: "ease-in-out",
      iterations: Infinity,
    });
  }
  return () => {
    animation?.cancel();
    el.style.outline = previous.outline;
    el.style.outlineOffset = previous.outlineOffset;
    el.style.boxShadow = previous.boxShadow;
  };
}

function makeTag(): HTMLElement {
  const tag = document.createElement("span");
  tag.textContent = "next";
  Object.assign(tag.style, {
    position: "fixed",
    zIndex: "1100",
    background: ROAD,
    color: "#2a1b00",
    fontFamily: "ui-sans-serif, system-ui, sans-serif",
    fontSize: "10px",
    fontWeight: "600",
    letterSpacing: ".06em",
    textTransform: "uppercase",
    padding: "1px 7px",
    borderRadius: "9px",
    whiteSpace: "nowrap",
    pointerEvents: "none",
    display: "none",
  });
  return tag;
}

let current: (() => void) | null = null; // one road on the page, also when the panel is drawn twice

/** Lights the road to `targets` and returns the undo. A new road takes the previous one away. */
export function showRoad(targets: GuideRef[]): () => void {
  current?.();
  let done = false;
  let marked: HTMLElement[] = [];
  let undoGlow: (() => void)[] = [];
  let lookTimer = 0; // set while a look is waiting
  let lastLook = 0;
  const tag = makeTag();
  document.body.appendChild(tag);

  const place = () => {
    let rect: Box | null = null;
    for (const el of marked) {
      if (el.isConnected && el.getClientRects().length > 0) rect = onScreen(el);
      if (rect) break;
    }
    if (!rect) {
      tag.style.display = "none";
      return;
    }
    tag.style.display = "block";
    tag.style.top = `${Math.max(0, rect.top - 11)}px`;
    tag.style.left = `${Math.max(0, rect.right - 8 - tag.offsetWidth)}px`;
  };

  const unmark = () => {
    undoGlow.forEach((undo) => undo());
    undoGlow = [];
    marked = [];
  };

  const lookUntil = (deadline: number) => {
    window.clearTimeout(lookTimer);
    lookTimer = 0;
    if (done) return;
    lastLook = Date.now();
    const found = drawn(targets.flatMap(locate));
    if (found.length === 0) {
      if (Date.now() < deadline) lookTimer = window.setTimeout(() => lookUntil(deadline), LOOK_EVERY_MS);
      return;
    }
    unmark();
    marked = found;
    undoGlow = found.map(glow);
    place();
  };

  // A control that the notebook drew again is a new element: look for it again for a while. A road with nothing lit (the cell
  // has not run yet, or took longer than the looking) keeps looking, less often, for as long as it lives.
  const watch = window.setInterval(() => {
    if (done) return;
    if (marked.length > 0 && marked.some((el) => !el.isConnected)) {
      unmark();
      lookUntil(Date.now() + GIVE_UP_MS);
    } else if (marked.length === 0 && !lookTimer && Date.now() - lastLook >= RETRY_MS) {
      lookUntil(0); // one look; the next comes from this watch
    }
    place();
  }, WATCH_MS);
  document.addEventListener("scroll", place, { capture: true, passive: true });
  window.addEventListener("resize", place);
  const follow = window.setInterval(place, 250);

  const undo = () => {
    if (done) return;
    done = true;
    window.clearTimeout(lookTimer);
    window.clearInterval(watch);
    window.clearInterval(follow);
    document.removeEventListener("scroll", place, true);
    window.removeEventListener("resize", place);
    unmark();
    tag.remove();
    if (current === undo) current = null;
  };
  current = undo;
  if (targets.length > 0) lookUntil(Date.now() + GIVE_UP_MS);
  return undo;
}
