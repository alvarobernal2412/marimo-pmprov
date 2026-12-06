// The logic of the cell locks that needs no DOM (the icons are cell-locks.ts): which cells the analyst opens to the agent. A cell is
// locked unless its id is in the unlocked set, so a cell added later starts locked. The UI only proposes a set; the provider decides
// and echoes the accepted one through the unlocked_cells trait. Tested with `npm test`.

// The ids of `ids` that are known cells, once each, in the order of `known`.
export function clean(ids: readonly string[], known: readonly string[]): string[] {
  const wanted = new Set(ids);
  return [...new Set(known)].filter((id) => wanted.has(id));
}

// Every id in the lists once, in order of first appearance (the cells the notebook has: those the provider listed and those on the page).
export function knownCells(...lists: readonly (readonly string[])[]): string[] {
  return [...new Set(lists.flat())];
}

export function isUnlocked(unlocked: readonly string[], id: string): boolean {
  return unlocked.includes(id);
}

// The set after the analyst clicked the lock of one cell. A cell that is not known is ignored.
export function toggleCell(unlocked: readonly string[], known: readonly string[], id: string): string[] {
  if (!known.includes(id)) return clean(unlocked, known);
  const next = isUnlocked(unlocked, id) ? unlocked.filter((c) => c !== id) : [...unlocked, id];
  return clean(next, known);
}

export function unlockAll(known: readonly string[]): string[] {
  return knownCells(known);
}

export function lockAll(): string[] {
  return [];
}

export function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

// A set the analyst asked for that the provider has not echoed yet. Until it does, the next click starts from this set, not from the
// older echoed one: click A and then B quickly keeps both intents.
export interface PendingLocks {
  ids: string[];
  at: number;
}
export const PENDING_MS = 3000;

// The set a click works on: the last one sent while that is recent, else the echoed one (the provider may have refused or changed it).
export function baseSet(echoed: readonly string[], pending: PendingLocks | null, now: number, ttl = PENDING_MS): readonly string[] {
  return pending && now - pending.at < ttl ? pending.ids : echoed;
}

// What is still pending after an echo: nothing once the echo is the set that was asked for.
export function settlePending(echoed: readonly string[], pending: PendingLocks | null): PendingLocks | null {
  return pending && !sameSet(echoed, pending.ids) ? pending : null;
}

// How a cell is spoken of ("cell 1", "cell 1 (load the log)"): marimo's own label is "<number>. <name>" and an unnamed cell is "_", which
// is not worth saying. Any other label, or none, is used as it is after "cell".
export function cellPhrase(cells: readonly { id: string; label?: string }[] | undefined, id: string): string {
  const label = cells?.find((c) => c.id === id)?.label?.trim() ?? "";
  const m = /^(\d+)\.\s*(.*)$/.exec(label);
  if (!m) return `cell ${label || id}`;
  const name = m[2].trim();
  return name === "" || name === "_" ? `cell ${m[1]}` : `cell ${m[1]} (${name})`;
}

// How a cell is called on its lock button: its label when the provider gave one, else its id.
export function cellName(cells: readonly { id: string; label?: string }[] | undefined, id: string): string {
  return cells?.find((c) => c.id === id)?.label?.trim() || id;
}
