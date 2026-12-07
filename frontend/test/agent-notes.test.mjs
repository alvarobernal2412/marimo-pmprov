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
const { isAgentNote, splitNotes, collectAnnotations, collectAllAnnotations, rowsOfView, isConfirmed, isListedNote, confirmedLabel } = await load("annotations.ts");
const { itemSignature } = await load("chat-items.ts");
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

const confirmedBy = (by) => ({ confirmed: { by, time: "2026-01-02T10:00:00Z" } });

test("an agent annotation is listed only once the analyst has confirmed it, and says so", () => {
  const suggestion = note("a1", "ai");
  const confirmed = note("a2", "ai", "2026-01-01T10:00:00Z", confirmedBy("Ana"));
  const human = note("h1", "human");
  assert.deepEqual([suggestion, confirmed, human].map(isListedNote), [false, true, true]);
  assert.deepEqual([suggestion, confirmed, human].map(isConfirmed), [false, true, false]);
  assert.equal(confirmedLabel(confirmed), "Agent, confirmed by Ana");
  assert.equal(confirmedLabel(suggestion), "");
  assert.equal(confirmedLabel(human), "");
  assert.equal(isConfirmed({ ...note("a3", "ai"), confirmed: { by: "", time: "" } }), false);
  assert.equal(isConfirmed({ ...note("h2", "human"), ...confirmedBy("Ana") }), false, "only an agent's annotation is confirmed");
});

test("the groups of a step: the analyst's, the agents' (all) and the ones the history lists", () => {
  const notes = [note("h1", "human"), note("a1", "ai"), note("a2", "ai", "2026-01-01T10:00:00Z", confirmedBy("Ana"))];
  const { human, agent, listed } = splitNotes(notes);
  assert.deepEqual(human.map((n) => n.annotationId), ["h1"]);
  assert.deepEqual(agent.map((n) => n.annotationId), ["a1", "a2"]);
  assert.deepEqual(listed.map((n) => n.annotationId), ["h1", "a2"]);
});

test("a confirmed agent annotation is a row of the Annotations tab, in time order, and keeps its confirmation", () => {
  const tree = {
    nodes: {
      s1: nodeOf("s1", [
        note("h-late", "human", "2026-01-01T12:00:00Z"),
        note("a-confirmed", "ai", "2026-01-01T11:00:00Z", confirmedBy("Ana")),
        note("a-suggestion", "ai", "2026-01-01T10:30:00Z"),
      ]),
    },
  };
  const rows = collectAnnotations(modelOf({}), tree);
  assert.deepEqual(rows.map((r) => r.annotation.annotationId), ["a-confirmed", "h-late"]);
  assert.equal(rows[0].annotation.confirmed.by, "Ana");
});

test("a confirmation is a change of a chat annotation's signature", () => {
  const item = { id: "n", role: "note", text: "t", time: "x", annotation_id: "a1" };
  assert.notEqual(itemSignature(item), itemSignature({ ...item, confirmed: true }));
});

test("an agent annotation edited first and confirmed afterwards is listed as confirmed", () => {
  const fresh = { ...note("a1", "ai", "2026-01-01T10:00:00Z", confirmedBy("Ana")), note: "agent text" };
  const staleCopy = { ...note("a1", "ai"), note: "reworded", editedByAnalyst: true, confirmed: null };
  const tree = { nodes: { s1: nodeOf("s1", [fresh]) } };
  const rows = collectAnnotations(modelOf({ edited_annotations: { a1: staleCopy } }), tree);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].annotation.note, "reworded");
  assert.equal(rows[0].annotation.confirmed.by, "Ana");
  assert.equal(isListedNote(tree.nodes.s1.annotations[0]), true);
});

test("the Human / AI switch splits every annotation by its author: the agents' side has suggestions and confirmed ones", () => {
  const confirmed = { confirmed: { by: "ana", time: "2026-01-01T13:00:00Z" } };
  const tree = {
    nodes: {
      s1: nodeOf("s1", [note("h-late", "human", "2026-01-01T12:00:00Z"), note("a-mid", "ai", "2026-01-01T11:00:00Z")]),
      s2: nodeOf("s2", [note("h-early", "human", "2026-01-01T10:00:00Z"), note("a-ok", "ai", "2026-01-01T09:00:00Z", confirmed)]),
    },
  };
  const all = collectAllAnnotations(modelOf({ removed_annotations: [] }), tree);
  assert.deepEqual(all.map((r) => r.annotation.annotationId), ["a-ok", "h-early", "a-mid", "h-late"]);
  assert.deepEqual(rowsOfView(all, "human").map((r) => r.annotation.annotationId), ["h-early", "h-late"]);
  assert.deepEqual(rowsOfView(all, "ai").map((r) => r.annotation.annotationId), ["a-ok", "a-mid"]);
  // the listed ones (the report, the counts of the cards) are unchanged: people's and the confirmed
  assert.deepEqual(collectAnnotations(modelOf({}), tree).map((r) => r.annotation.annotationId), ["a-ok", "h-early", "h-late"]);
  // a removed agent annotation is on neither side
  assert.deepEqual(rowsOfView(collectAllAnnotations(modelOf({ removed_annotations: ["a-mid"] }), tree), "ai").map((r) => r.annotation.annotationId), ["a-ok"]);
});
