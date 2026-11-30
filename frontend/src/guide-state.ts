// The guide's logic the page uses, kept apart from the DOM so it can be tested with node.
import type { AnnotationJson } from "./types";
import { shownDetail } from "./traces";

/** What a guide step points at: a pin on an artifact, or a named control of the panel. */
export type GuideRef = { artifactName: string; granularity: string; detail: string | null } | { control: string };

export interface GuideStopJson {
  id: string;
  title: string;
  goal: string;
  annotations: string[];
}

/** The `guide` trait as the Python side syncs it. */
export interface GuideJson {
  title: string;
  stops: GuideStopJson[];
  current: number;
  next: { label: string; targets: GuideRef[] } | Record<string, never>;
  message: string;
  reached: { stop: number; token: number } | Record<string, never>;
  counts: { steps: number; detours: number };
}

export interface StopRow {
  index: number;
  title: string;
  goal: string;
  state: "done" | "current" | "later";
}

export function stopRows(guide: GuideJson): StopRow[] {
  return guide.stops.map((stop, index) => ({
    index,
    title: stop.title,
    goal: stop.goal,
    state: index < guide.current ? "done" : index === guide.current ? "current" : "later",
  }));
}

export interface StopGroups {
  reached: StopRow[];
  current: StopRow | null;
  later: StopRow[];
}

/** The rows split for the timeline: the stops already reached (folded into one row), the current stop, the later stops. */
export function stopGroups(rows: StopRow[]): StopGroups {
  return {
    reached: rows.filter((row) => row.state === "done"),
    current: rows.find((row) => row.state === "current") ?? null,
    later: rows.filter((row) => row.state === "later"),
  };
}

/** The label of the folded row of reached stops: "1 stop reached", "3 stops reached". */
export function reachedLabel(count: number): string {
  return `${count} ${count === 1 ? "stop" : "stops"} reached`;
}

/** Which sections of the panel are open; a missing entry takes the default (the reached stops start folded). */
export interface GuideOpen {
  timeline?: boolean;
  reached?: boolean;
  annotations?: boolean;
}

export function sectionOpen(open: GuideOpen | undefined, section: keyof GuideOpen): boolean {
  const value = open?.[section];
  if (typeof value === "boolean") return value;
  return section !== "reached";
}

function annotationsOf(guide: GuideJson, stop: number, byId: Map<string, AnnotationJson>): AnnotationJson[] {
  const found: AnnotationJson[] = [];
  for (const id of guide.stops[stop]?.annotations ?? []) {
    const annotation = byId.get(id);
    if (annotation) found.push(annotation);
  }
  return found;
}

/** The annotations of every stop before the current one, newest stop first, each stop's annotations in recorded order. */
export function annotationsFound(guide: GuideJson, byId: Map<string, AnnotationJson>): { stop: number; annotation: AnnotationJson }[] {
  const found: { stop: number; annotation: AnnotationJson }[] = [];
  const last = Math.min(guide.current, guide.stops.length) - 1;
  for (let stop = last; stop >= 0; stop--) {
    for (const annotation of annotationsOf(guide, stop, byId)) found.push({ stop, annotation });
  }
  return found;
}

/** The pages of the popup shown on reaching a stop: that stop's annotations. */
export function popupPages(guide: GuideJson, byId: Map<string, AnnotationJson>): AnnotationJson[] {
  const reached = guide.reached as { stop?: number };
  return typeof reached.stop === "number" ? annotationsOf(guide, reached.stop, byId) : [];
}

/** What an annotation's first pin is about, in words: "trace A → Z", "link L → K", "the whole process map". */
export function pinWords(annotation: AnnotationJson): string {
  const ref = annotation.artifacts[0];
  if (!ref) return "";
  if (!ref.detail) return `the whole ${ref.artifactName.replace(/_/g, " ")}`;
  if (ref.granularity === "link") {
    // recorded as "L -> K (label)": only the ends are worth showing
    return `link ${ref.detail.replace(/\s*\(.*\)\s*$/, "").replace(/\s*->\s*/, " → ")}`;
  }
  return `${ref.granularity} ${shownDetail(ref.granularity, ref.detail)}`;
}

export function isArtifactRef(ref: GuideRef): ref is Extract<GuideRef, { artifactName: string }> {
  return "artifactName" in ref;
}

export function controlOf(ref: GuideRef): string | null {
  return "control" in ref ? ref.control : null;
}

export function allReached(guide: GuideJson): boolean {
  return guide.current >= guide.stops.length;
}

export interface Box {
  top: number;
  left: number;
  right: number;
  bottom: number;
}

/** The part of `box` that lies inside `clip`, or null when none of it does (an empty or touching overlap counts as none). */
export function intersectBoxes(box: Box, clip: Box): Box | null {
  const top = Math.max(box.top, clip.top);
  const left = Math.max(box.left, clip.left);
  const right = Math.min(box.right, clip.right);
  const bottom = Math.min(box.bottom, clip.bottom);
  return right > left && bottom > top ? { top, left, right, bottom } : null;
}
