import type { AgentJson } from "../types";
import { isAiAgent } from "../annotations";

// "AI · <model>" for an AI agent (just "AI" when no model was recorded); null for a person, who gets no badge.
export function agentBadgeText(agent: AgentJson | null | undefined): string | null {
  if (!agent || !isAiAgent(agent)) return null;
  return agent.model ? `AI · ${agent.model}` : "AI";
}

export function agentBadge(agent: AgentJson | null | undefined): HTMLElement | null {
  const text = agentBadgeText(agent);
  if (text === null) return null;
  const badge = document.createElement("span");
  badge.className = "pw-agent-badge";
  badge.textContent = text;
  badge.title = `Made by ${agent!.display_name}`;
  return badge;
}
