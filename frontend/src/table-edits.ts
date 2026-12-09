// The agent's pending changes to tables (a filtered view, a chart tab), listed in the chat drawer above the composer with Keep and
// Undo. This file is the pure part: reading what the provider sent, the state of the rows and the request a button sends.
// The strip itself is drawn by chat-drawer.ts. Shown in app mode too, where there is no cell to carry a banner.
import { cleanReason } from "./cell-edits";

export interface TableEdit {
  // "table:<change>"; what the provider's keep_edit / undo_edit take
  id: string;
  kind: string;
  label: string;
}

export const MAX_TABLE_EDITS = 50;
export const MAX_LABEL_CHARS = 200;

// What `table_edits` holds, made safe to draw: entries with a non-empty string id, at most 50, labels at most 200 characters
export function readTableEdits(value: unknown): TableEdit[] {
  if (!Array.isArray(value)) return [];
  const out: TableEdit[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (out.length >= MAX_TABLE_EDITS) break;
    if (!raw || typeof raw !== "object") continue;
    const { id, kind, label } = raw as Record<string, unknown>;
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    seen.add(id);
    const text = typeof label === "string" ? label.trim().slice(0, MAX_LABEL_CHARS) : "";
    out.push({ id, kind: typeof kind === "string" ? kind : "", label: text || "Change to a table" });
  }
  return out;
}

// What the strip asks of the analyst while an Undo is confirmed (the reason typed so far), and which Undo requests are out
export interface TableEditState {
  asking: Map<string, string>;
  sent: Set<string>;
}

// Forget the state of edits that are no longer listed (decided, or the conversation was reset)
export function pruneState(edits: TableEdit[], state: TableEditState): void {
  const ids = new Set(edits.map((e) => e.id));
  for (const id of [...state.asking.keys()]) if (!ids.has(id)) state.asking.delete(id);
  for (const id of [...state.sent]) if (!ids.has(id)) state.sent.delete(id);
}

// What the strip shows: changes whenever a row must be redrawn
export function stripSignature(edits: TableEdit[], busy: boolean, state: TableEditState): string {
  return JSON.stringify([busy, edits.map((e) => [e.id, e.kind, e.label, state.asking.has(e.id), state.sent.has(e.id)])]);
}

// The message a button sends: the same request kinds as the cell banner (the provider's keep_edit and undo_edit), with the id in
// `cell_id`. Keep carries no reason; an Undo carries the cleaned one ("" when none).
export function decisionRequest(kind: "edit_keep" | "edit_undo", id: string, reason = ""): Record<string, unknown> {
  return kind === "edit_undo" ? { cell_id: id, reason: cleanReason(reason) } : { cell_id: id };
}
