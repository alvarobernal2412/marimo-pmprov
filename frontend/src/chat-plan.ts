// The Plan card: the agent's numbered plan before it acts, with Go and Change while it is open. What the card offers is decided in
// planView (tested with `npm test`); fillPlan builds the nodes. The plan is read as light Markdown like any agent text.
import { button, div, renderMarkdown } from "./chat-dom";
import type { ChatItem } from "./chat-items";

export type PlanState = "open" | "approved" | "replaced";

export interface PlanView {
  state: PlanState;
  // Go and Change are offered only while the plan is open, and not to a reviewer
  buttons: boolean;
  // they wait while the agent works
  disabled: boolean;
  // the quiet line of a plan that is no longer open ("" while it is)
  status: string;
}

export function planState(item: Pick<ChatItem, "state">): PlanState {
  return item.state === "approved" || item.state === "replaced" ? item.state : "open";
}

export function planView(item: Pick<ChatItem, "state">, busy: boolean, reviewer: boolean): PlanView {
  const state = planState(item);
  return {
    state,
    buttons: state === "open" && !reviewer,
    disabled: busy,
    status: state === "approved" ? "Approved" : state === "replaced" ? "Replaced by a later message" : "",
  };
}

export const PLAN_STYLES = `
.plan-card { padding: 8px 12px; border-radius: 12px; background: var(--surface); border-left: 3px solid var(--accent); }
.plan-card.closed { border-left-color: var(--line); }
.plan-label { margin-bottom: 4px; font-size: 12px; font-weight: 600; color: var(--muted); }
.plan-body > :last-child { margin-bottom: 0; }
.plan-body p { margin: 0 0 8px; white-space: pre-wrap; }
.plan-body ul, .plan-body ol { margin: 0 0 8px; padding-left: 24px; }
.plan-body li { margin: 0 0 4px; }
.plan-actions { display: flex; gap: 8px; margin-top: 8px; }
.plan-card .text-btn:not(.primary) { background: var(--bg); border: 1px solid var(--line); }
.plan-card .text-btn:not(.primary):hover:not(:disabled) { background: var(--line); }
`;

export interface PlanActions {
  busy: boolean;
  reviewer: boolean;
  onGo(): void;
  onChange(): void;
}

// Rebuild the card's content in `node`
export function fillPlan(node: HTMLElement, item: ChatItem, actions: PlanActions): void {
  const view = planView(item, actions.busy, actions.reviewer);
  const card = div(`plan-card${view.state === "open" ? "" : " closed"}`);
  const label = div("plan-label");
  label.textContent = view.status ? `Plan. ${view.status}` : "Plan";
  const body = div("plan-body");
  renderMarkdown(body, item.text);
  card.append(label, body);
  if (view.buttons) {
    const row = div("plan-actions");
    const go = button("Go", "text-btn primary", () => {
      go.disabled = true; // one Go: the card is redrawn when the provider answers
      change.disabled = true;
      actions.onGo();
    });
    const change = button("Change", "text-btn", actions.onChange);
    go.dataset.focus = "plan-go";
    change.dataset.focus = "plan-change";
    go.setAttribute("aria-label", "Go: carry out this plan");
    change.setAttribute("aria-label", "Change the plan");
    for (const b of [go, change]) {
      b.disabled = view.disabled;
      if (view.disabled) b.title = "The agent is working";
    }
    row.append(go, change);
    card.appendChild(row);
  }
  node.appendChild(card);
}
