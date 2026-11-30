// The card shown when the student reaches a stop of the guided tutorial: the stop's annotations, one page each, over the top
// right of the artifact the first annotation is about. It is placed on document.body, outside the widget's shadow root, so its
// styles are set inline. While it is open, a press on its text or Escape leaves the annotation's marks on the map (Escape does
// not close the card). Under 640 px it sits in the notebook's flow, just above that artifact. The student moves on with
// "Continue on the road".

import type { AnnotationJson, TagJson } from "./types";
import { pinWords } from "./guide-state";
import { findTargets, highlightFound, keepMarksWhile } from "./highlight";

const ROAD = "#D99A1C";
const ACCENT = "#0EA5E9";
const NARROW_PX = 640;
const LOOK_EVERY_MS = 200;
const GIVE_UP_MS = 6000;
const WATCH_MS = 1000;

export interface PopupOptions {
  /** The last stop of the tutorial: its button says "Finish". */
  last?: boolean;
  /** Called on each page shown, with whether it is the last page (the one with the Continue button). */
  onPage?: (lastPage: boolean) => void;
}

function palette() {
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  return dark
    ? { surface: "#1E293B", ink: "#F8FAFC", muted: "#94A3B8", line: "#334155", kicker: "#F6CD73" }
    : { surface: "#FFFFFF", ink: "#0F172A", muted: "#64748B", line: "#E2E8F0", kicker: "#7A5205" };
}

function chip(tag: TagJson): HTMLElement {
  const el = document.createElement("span");
  el.textContent = `#${tag.name}`;
  const color = tag.color || "#64748B";
  Object.assign(el.style, {
    background: `color-mix(in srgb, ${color} 20%, transparent)`,
    color,
    borderRadius: "999px",
    padding: "1px 8px",
    fontSize: "11px",
  });
  return el;
}

function button(text: string, primary: boolean, colors: ReturnType<typeof palette>): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.textContent = text;
  Object.assign(el.style, {
    font: "inherit",
    fontSize: "12px",
    fontWeight: primary ? "600" : "400",
    padding: "5px 12px",
    borderRadius: "6px",
    cursor: "pointer",
    border: `1px solid ${primary ? ACCENT : colors.line}`,
    background: primary ? ACCENT : "transparent",
    color: primary ? "white" : colors.ink,
  });
  return el;
}

let current: (() => void) | null = null; // one pop-up on the page, also when the panel is drawn twice

/** Opens the pop-up of a stop and returns the function that closes it. A new pop-up closes the previous one. */
export function openPopup(
  annotations: AnnotationJson[],
  stopTitle: string,
  stopNumber: number,
  onDone: () => void,
  options: PopupOptions = {},
): () => void {
  current?.();
  const colors = palette();
  let page = 0;
  let closed = false;
  let anchor: HTMLElement | null = null;
  let lookTimer = 0;

  const card = document.createElement("div");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "Stop reached");
  const release = keepMarksWhile(card);
  Object.assign(card.style, {
    boxSizing: "border-box",
    zIndex: "1050",
    background: colors.surface,
    color: colors.ink,
    border: `1px solid ${colors.line}`,
    borderTop: `4px solid ${ROAD}`,
    borderRadius: "8px",
    padding: "12px 14px",
    boxShadow: "0 10px 30px rgba(0,0,0,.2)",
    fontFamily: "ui-sans-serif, system-ui, sans-serif",
    fontSize: "13px",
    lineHeight: "1.5",
    textAlign: "left",
  });

  const draw = () => {
    card.textContent = "";
    const note = annotations[page] as AnnotationJson | undefined;
    const lastPage = page >= annotations.length - 1;

    const kicker = document.createElement("div");
    kicker.textContent = annotations.length > 0
      ? `Stop ${stopNumber} reached · annotation ${page + 1} of ${annotations.length}`
      : `Stop ${stopNumber} reached`;
    Object.assign(kicker.style, { fontSize: "11px", letterSpacing: ".06em", textTransform: "uppercase", color: colors.kicker, fontWeight: "600" });
    card.appendChild(kicker);

    const title = document.createElement("div");
    title.textContent = stopTitle;
    Object.assign(title.style, { fontSize: "16px", fontWeight: "600", margin: "2px 0 8px" });
    card.appendChild(title);

    if (note) {
      if (note.tags.length > 0) {
        const tags = document.createElement("div");
        Object.assign(tags.style, { display: "flex", gap: "6px", flexWrap: "wrap" });
        note.tags.forEach((tag) => tags.appendChild(chip(tag)));
        card.appendChild(tags);
      }
      const text = document.createElement("p");
      text.textContent = note.note || note.title;
      Object.assign(text.style, { margin: "6px 0", whiteSpace: "pre-wrap" });
      card.appendChild(text);
      const words = pinWords(note);
      if (words) {
        const pin = document.createElement("div");
        pin.textContent = `◎ ${words}`;
        Object.assign(pin.style, { fontSize: "12px", fontFamily: "ui-monospace, monospace", color: ROAD });
        card.appendChild(pin);
      }
    }

    const nav = document.createElement("div");
    Object.assign(nav.style, { display: "flex", justifyContent: "space-between", gap: "8px", alignItems: "center", marginTop: "10px" });
    const previous = button("Previous", false, colors);
    previous.disabled = page === 0;
    if (previous.disabled) previous.style.opacity = "0.4";
    previous.addEventListener("click", () => turn(page - 1));
    nav.appendChild(previous);
    if (lastPage) {
      const go = button(options.last ? "Finish" : "Continue on the road", true, colors);
      go.dataset.pwGuide = "continue";
      go.addEventListener("click", () => {
        close();
        onDone();
      });
      nav.appendChild(go);
    } else {
      const next = button("Next annotation", true, colors);
      next.addEventListener("click", () => turn(page + 1));
      nav.appendChild(next);
    }
    card.appendChild(nav);
    place();
    options.onPage?.(lastPage);
  };

  const turn = (to: number) => {
    page = Math.max(0, Math.min(annotations.length - 1, to));
    draw();
    const note = annotations[page];
    // only the pins on the page: a pin of another map would leave the whole map marked
    if (note) highlightFound(note.artifacts ?? []);
  };

  // Over the top right of the artifact when it is on the page, else the top right of the window; above it in the flow when narrow.
  const place = () => {
    if (closed) return;
    const target = anchor && anchor.isConnected ? anchor : null;
    if (window.innerWidth < NARROW_PX && target) {
      if (card.nextSibling !== target) target.before(card);
      Object.assign(card.style, { position: "static", width: "auto", margin: "0 0 10px", top: "", left: "" });
      return;
    }
    if (card.parentNode !== document.body) document.body.appendChild(card);
    const width = Math.min(380, window.innerWidth - 24);
    const rect = target?.getBoundingClientRect();
    const top = rect ? Math.max(12, rect.top + 12) : 16;
    const left = rect ? Math.min(rect.right - width - 12, window.innerWidth - width - 12) : window.innerWidth - width - 16;
    Object.assign(card.style, { position: "fixed", width: `${width}px`, margin: "0", top: `${top}px`, left: `${Math.max(12, left)}px` });
  };

  const firstName = annotations.find((note) => note.artifacts?.[0]?.artifactName)?.artifacts[0].artifactName ?? "";
  const lookUntil = (deadline: number) => {
    window.clearTimeout(lookTimer);
    if (closed || !firstName) return;
    const found = findTargets([firstName]);
    anchor = found.find((el) => el.getClientRects().length > 0) ?? found[0] ?? null;
    if (anchor) place();
    else if (Date.now() < deadline) lookTimer = window.setTimeout(() => lookUntil(deadline), LOOK_EVERY_MS);
  };
  // the notebook draws the artifact again when its cell re-runs: look for the new one
  const watch = window.setInterval(() => {
    if (anchor && !anchor.isConnected) {
      anchor = null;
      lookUntil(Date.now() + GIVE_UP_MS);
    }
    place();
  }, WATCH_MS);
  document.addEventListener("scroll", place, true);
  window.addEventListener("resize", place);

  const close = () => {
    if (closed) return;
    closed = true;
    window.clearTimeout(lookTimer);
    window.clearInterval(watch);
    document.removeEventListener("scroll", place, true);
    window.removeEventListener("resize", place);
    card.remove();
    release();
    if (current === close) current = null;
  };
  current = close;

  document.body.appendChild(card);
  lookUntil(Date.now() + GIVE_UP_MS);
  turn(0);
  return close;
}
