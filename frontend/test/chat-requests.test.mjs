// Tests of the queue every chat request goes through (chat-requests.ts), run with `npm test`.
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
const { RequestQueue } = await load("chat-requests.ts");

function setup() {
  const sent = [];
  const timers = [];
  const clock = {
    set: (callback, ms) => {
      const handle = { callback, ms, live: true };
      timers.push(handle);
      return handle;
    },
    clear: (handle) => {
      handle.live = false;
    },
  };
  const queue = new RequestQueue((target, payload) => sent.push([target, payload.id]), clock, 40);
  const tick = () => {
    const due = timers.filter((t) => t.live);
    timers.length = 0;
    for (const t of due) t.callback();
  };
  return { queue, sent, tick };
}
const req = (id, kind = "send") => ({ id, kind });

test("the first request goes at once, the next ones one per gap, in order", () => {
  const { queue, sent, tick } = setup();
  queue.push("m", req("a"));
  queue.push("m", req("b"));
  queue.push("m", req("c", "stop"));
  assert.deepEqual(sent, [["m", "a"]]);
  tick();
  assert.deepEqual(sent.map((s) => s[1]), ["a", "b"]);
  tick();
  assert.deepEqual(sent.map((s) => s[1]), ["a", "b", "c"]);
  tick();
  queue.push("m", req("d"));
  assert.deepEqual(sent.map((s) => s[1]), ["a", "b", "c", "d"], "after a pause the next goes at once again");
});

test("consecutive framing requests not yet sent collapse to the last, other kinds never do", () => {
  const { queue, sent, tick } = setup();
  queue.push("m", req("s1"));
  queue.push("m", req("f1", "framing"));
  queue.push("m", req("f2", "framing"));
  queue.push("m", req("r1", "context_remove"));
  queue.push("m", req("r2", "context_remove"));
  queue.push("m", req("f3", "framing"));
  for (let i = 0; i < 6; i += 1) tick();
  assert.deepEqual(sent.map((s) => s[1]), ["s1", "f2", "r1", "r2", "f3"]);
});

test("a framing request is not collapsed into one of another page or after another kind", () => {
  const { queue, sent, tick } = setup();
  queue.push("m", req("s1"));
  queue.push("m", req("f1", "framing"));
  queue.push("other", req("f2", "framing"));
  for (let i = 0; i < 4; i += 1) tick();
  assert.deepEqual(sent.map((s) => s[1]), ["s1", "f1", "f2"]);
});

test("flush sends what is left at once, in order, and stops the clock", () => {
  const { queue, sent, tick } = setup();
  queue.push("m", req("a"));
  queue.push("m", req("b"));
  queue.push("m", req("c"));
  queue.flush();
  assert.deepEqual(sent.map((s) => s[1]), ["a", "b", "c"]);
  assert.equal(queue.waiting, 0);
  tick();
  assert.deepEqual(sent.map((s) => s[1]), ["a", "b", "c"]);
  queue.push("m", req("d"));
  assert.equal(sent.length, 4);
});
