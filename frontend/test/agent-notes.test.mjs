// Tests of the rule that keeps an AI agent's annotations out of the Annotations tab (annotations.ts), run with `npm test`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

async function load(entry) {
  const bundled = await build({
    entryPoints: [new URL(`../src/${entry}`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")],
    bundle: true,
    format: "esm",
    write: false,
    logLevel: "silent",
  });
  return import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64"));
}
const { isAgentNote, splitNotes, collectAnnotations } = await load("annotations.ts");
const { agentBadgeText } = await load("components/agent-badge.ts");

const note = (id, agentType, timestamp = "2026-01-01T10:00:00Z", extra = {}) => ({
  annotationId: id,
  title: id,
  note: id,
  tags: [],
  artifacts: [],
  author: { agent_id: `${agentType}-1`, agent_type: agentType, display_name: agentType, model: agentType === "ai" ? "m-1" : null },
  timestamp,
  ...extra,
});

test("an annotation is an agent annotation exactly when its author is an AI agent", () => {
  assert.equal(isAgentNote(note("a", "ai")), true);
  assert.equal(isAgentNote(note("a", "human")), false);
  assert.equal(isAgentNote({ ...note("a", "human"), author: undefined }), false);
});

test("annotations split into the analyst's and the agents', each keeping its order", () => {
  const notes = [note("h1", "human"), note("a1", "ai"), note("h2", "human"), note("a2", "ai")];
  const { human, agent } = splitNotes(notes);
  assert.deepEqual(human.map((n) => n.annotationId), ["h1", "h2"]);
  assert.deepEqual(agent.map((n) => n.annotationId), ["a1", "a2"]);
});

function modelOf(values) {
  return { get: (key) => values[key] };
}
const nodeOf = (stateId, annotations) => ({ stateId, annotations });

test("the annotation list, its count and its order contain no agent annotations, while the nodes keep them", () => {
  const tree = {
    nodes: {
      s1: nodeOf("s1", [note("h-late", "human", "2026-01-01T12:00:00Z"), note("a-mid", "ai", "2026-01-01T11:00:00Z")]),
      s2: nodeOf("s2", [note("h-early", "human", "2026-01-01T10:00:00Z")]),
    },
  };
  const rows = collectAnnotations(modelOf({}), tree);
  assert.deepEqual(rows.map((r) => r.annotation.annotationId), ["h-early", "h-late"]);
  assert.deepEqual(tree.nodes.s1.annotations.map((a) => a.annotationId).sort(), ["a-mid", "h-late"]);
});

test("an agent annotation edited by the analyst stays an agent annotation and is marked as edited", () => {
  const tree = { nodes: { s1: nodeOf("s1", [note("a1", "ai")]) } };
  const edited = { a1: { ...note("a1", "ai"), note: "fixed", editedByAnalyst: true } };
  const rows = collectAnnotations(modelOf({ edited_annotations: edited }), tree);
  assert.equal(rows.length, 0);
  const [kept] = tree.nodes.s1.annotations;
  assert.equal(isAgentNote(kept), true);
  assert.equal(kept.note, "fixed");
  assert.equal(kept.editedByAnalyst, true);
});

test("only an AI step gets a badge, naming the model when there is one", () => {
  assert.equal(agentBadgeText({ agent_id: "x", agent_type: "ai", display_name: "claude", model: "claude-fable-5-2" }), "AI · claude-fable-5-2");
  assert.equal(agentBadgeText({ agent_id: "x", agent_type: "ai", display_name: "claude" }), "AI");
  assert.equal(agentBadgeText({ agent_id: "h", agent_type: "human", display_name: "ana" }), null);
  assert.equal(agentBadgeText(null), null);
  assert.equal(agentBadgeText(undefined), null);
});
