// The summary card shown when the analyst comes back: a headline, a few lines of what changed and what waits for her, and, when the
// provider asks for it, a button that sends the question for a summary through the normal send path. The provider computes the content
// (no model call); what the card offers is decided in summaryView (tested with `npm test`) and fillSummary builds the nodes.
import { button, div } from "./chat-dom";
import type { ChatItem } from "./chat-items";

export interface SummaryView {
  lines: string[];
  // the "Ask the agent for a summary" button: only when the provider asked for it, and not for a reviewer
  ask: boolean;
  // it waits while the agent works
  disabled: boolean;
}

export const ASK_LABEL = "Ask the agent for a summary";

export function summaryView(item: Pick<ChatItem, "lines" | "ask">, busy: boolean, reviewer: boolean): SummaryView {
  return {
    lines: (item.lines ?? []).filter((line) => typeof line === "string" && line.trim() !== ""),
    ask: item.ask === true && !reviewer,
    disabled: busy,
  };
}

// The message the button sends; `since` is the provider's own text for the moment (the history is read against it), kept as it is.
export function askMessage(since: string): string {
  return `Summarise what changed since ${since} and what is still open, citing the steps.`;
}

export const SUMMARY_STYLES = `
.summary-card { padding: 8px 12px; border-radius: 12px; background: var(--surface); }
.summary-head { font-weight: 600; }
.summary-lines { margin: 4px 0 0; padding-left: 24px; color: var(--muted); font-size: 13px; }
.summary-lines li { margin: 0 0 2px; overflow-wrap: anywhere; }
.summary-actions { margin-top: 8px; }
.summary-card .text-btn { background: var(--bg); border: 1px solid var(--line); }
.summary-card .text-btn:hover:not(:disabled) { background: var(--line); }
`;

export interface SummaryActions {
  busy: boolean;
  reviewer: boolean;
  onAsk(): void;
}

// Rebuild the card's content in `node`
export function fillSummary(node: HTMLElement, item: ChatItem, actions: SummaryActions): void {
  const view = summaryView(item, actions.busy, actions.reviewer);
  const card = div("summary-card");
  const head = div("summary-head");
  head.textContent = item.text;
  card.appendChild(head);
  if (view.lines.length > 0) {
    const list = document.createElement("ul");
    list.className = "summary-lines";
    for (const line of view.lines) {
      const li = document.createElement("li");
      li.textContent = line;
      list.appendChild(li);
    }
    card.appendChild(list);
  }
  if (view.ask) {
    const row = div("summary-actions");
    const ask = button(ASK_LABEL, "text-btn", () => {
      ask.disabled = true; // one question per click: the card is redrawn when the agent starts
      actions.onAsk();
    });
    ask.dataset.focus = "summary-ask";
    ask.disabled = view.disabled;
    if (view.disabled) ask.title = "The agent is working";
    row.appendChild(ask);
    card.appendChild(row);
  }
  node.appendChild(card);
}
