// Shared, non-synced navigation state stashed directly on the anywidget
// model object (not a traitlet — it's pure client-side UI state, so it must
// survive re-renders without round-tripping through Python). Currently holds
// the tree tab's Miller-columns drill-down path: the confirmed chain of
// stateIds from the root down to whatever the user last clicked into. Other
// views (e.g. curated) read this to know "which branch is the user
// interacting with right now" without needing their own copy of it.
export interface TreeNavState {
  _pwTreePath?: string[];
  // reviewer replay: parent stateId -> child last stepped back from (for redo)
  _pwForward?: Record<string, string>;
  // annotation composer draft, so a re-render never loses what is being typed
  _pwDraft?: { note: string; tags: string };
  // an annotation is waiting to be added until the notebook has recorded a dragged figure (see watched-figure.ts)
  _pwAdding?: boolean;
  // which side of the Human / AI switch the Annotations tab shows (the analysts' own by default)
  _pwAuthorView?: "human" | "ai";
  // PDF export: the pending request id, or the last error
  _pwExport?: { pending?: string; error?: string };
}

export function getActivePath(model: unknown): string[] | null {
  const path = (model as TreeNavState)._pwTreePath;
  return path && path.length > 0 ? path : null;
}
