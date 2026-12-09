// Tests of the page side of table control (table-control.ts), run with `npm test`.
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
const { parseTableRequest, runTableRequest, SeenIds, hasTableControl, EVENT_OF_KIND, REPLY_EVENT } = await load("table-control.ts");

function fakeWindow(patched, onRequest) {
  const target = new EventTarget();
  const win = {
    addEventListener: (n, l) => target.addEventListener(n, l),
    removeEventListener: (n, l) => target.removeEventListener(n, l),
    dispatchEvent: (e) => target.dispatchEvent(e),
  };
  if (patched) win.__marimoTableControl = { version: 1 };
  const requests = [];
  for (const name of Object.values(EVENT_OF_KIND)) {
    target.addEventListener(name, (e) => {
      requests.push([name, e.detail]);
      if (onRequest) onRequest(e.detail, (reply) => target.dispatchEvent(new CustomEvent(REPLY_EVENT, { detail: reply })));
    });
  }
  return { win, requests, target };
}
function manualClock() {
  const timers = [];
  return {
    clock: { set: (cb, ms) => { const t = { cb, ms, live: true }; timers.push(t); return t; }, clear: (t) => { t.live = false; } },
    fire: () => timers.filter((t) => t.live).forEach((t) => { t.live = false; t.cb(); }),
  };
}
const REQ = { id: "r1", kind: "view", detail: { table: "emfo-0", query: "x" }, timeoutMs: 5000 };

test("parseTableRequest accepts the three kinds and bounds the timeout", () => {
  assert.equal(parseTableRequest(REQ).kind, "view");
  assert.equal(parseTableRequest({ ...REQ, kind: "state", detail: {} }).kind, "state");
  assert.equal(parseTableRequest({ ...REQ, timeoutMs: 1 }).timeoutMs, 1000);
  assert.equal(parseTableRequest({ ...REQ, timeoutMs: 1e9 }).timeoutMs, 120000);
  assert.equal(parseTableRequest({ ...REQ, timeoutMs: undefined }).timeoutMs, 30000);
});

test("parseTableRequest rejects what is not a request", () => {
  for (const bad of [null, "x", 3, {}, { ...REQ, id: "" }, { ...REQ, id: 4 }, { ...REQ, kind: "eval" }, { ...REQ, kind: "toString" }, { ...REQ, detail: null }, { ...REQ, detail: [] }]) {
    assert.equal(parseTableRequest(bad), null);
  }
});

test("hasTableControl wants version 1", () => {
  assert.equal(hasTableControl({}), false);
  assert.equal(hasTableControl({ __marimoTableControl: { version: 2 } }), false);
  assert.equal(hasTableControl({ __marimoTableControl: { version: 1 } }), true);
});

test("SeenIds claims an id once", () => {
  const seen = new SeenIds();
  assert.equal(seen.claim("a"), true);
  assert.equal(seen.claim("a"), false);
  assert.equal(seen.claim("b"), true);
});

test("without a patched marimo the answer is unavailable at once and nothing is dispatched", () => {
  const { win, requests } = fakeWindow(false);
  const sent = [];
  runTableRequest(REQ, win, (r) => sent.push(r));
  assert.deepEqual(sent, [{ id: "r1", phase: "unavailable" }]);
  assert.equal(requests.length, 0);
});

test("a request is acknowledged, dispatched with a fresh requestId, and marimo's reply is the result", () => {
  const { win, requests } = fakeWindow(true, (detail, reply) => reply({ requestId: detail.requestId, ok: true, table: detail.table }));
  const sent = [];
  runTableRequest(REQ, win, (r) => sent.push(r), manualClock().clock);
  assert.equal(requests.length, 1);
  assert.equal(requests[0][0], "marimo:table-view");
  assert.equal(requests[0][1].table, "emfo-0");
  assert.match(requests[0][1].requestId, /^pw-/);
  assert.deepEqual(sent.map((r) => r.phase), ["ack", "result"]);
  assert.equal(sent[1].detail.ok, true);
});

test("a reply for another request is ignored and the wait ends in a timeout reply", () => {
  const { win, target } = fakeWindow(true);
  const clk = manualClock();
  const sent = [];
  runTableRequest(REQ, win, (r) => sent.push(r), clk.clock);
  target.dispatchEvent(new CustomEvent(REPLY_EVENT, { detail: { requestId: "other", ok: true } }));
  assert.deepEqual(sent.map((r) => r.phase), ["ack"]);
  clk.fire();
  assert.deepEqual(sent.map((r) => r.phase), ["ack", "result"]);
  assert.deepEqual(sent[1].detail, { ok: false, error: "timeout" });
});

test("only the first reply counts and the listener is gone afterwards", () => {
  const { win, requests, target } = fakeWindow(true);
  const sent = [];
  runTableRequest({ ...REQ, kind: "chart_tabs", detail: { table: "t", tabs: [] } }, win, (r) => sent.push(r), manualClock().clock);
  const id = requests[0][1].requestId;
  assert.equal(requests[0][0], "marimo:chart-tabs");
  target.dispatchEvent(new CustomEvent(REPLY_EVENT, { detail: { requestId: id, ok: true } }));
  target.dispatchEvent(new CustomEvent(REPLY_EVENT, { detail: { requestId: id, ok: false } }));
  assert.equal(sent.filter((r) => r.phase === "result").length, 1);
});

test("a request carries its creation time and a page that has just started ignores a stale one", async () => {
  const { isStale, STALE_MS } = await load("table-control.ts");
  const fresh = parseTableRequest({ ...REQ, created: 10_000 });
  assert.equal(fresh.created, 10_000);
  assert.equal(isStale(fresh, 10_000 + STALE_MS), false);
  assert.equal(isStale(fresh, 10_000 + STALE_MS + 1), true);
  assert.equal(isStale(parseTableRequest(REQ), 1e15), false); // no creation time: handled
  assert.equal(parseTableRequest({ ...REQ, created: "x" }).created, undefined);
});

test("armTableControl does not replay a stale request on its first look but handles a fresh one", async () => {
  const { armTableControl } = await load("table-control.ts");
  const win = globalThis.window = new EventTarget();
  win.__marimoTableControl = { version: 1 };
  const dispatched = [];
  for (const name of Object.values(EVENT_OF_KIND)) win.addEventListener(name, (e) => dispatched.push(e.detail.table));
  const store = { table_requests: [
    { ...REQ, id: "old", detail: { table: "old" }, created: Date.now() - 60_000 },
    { ...REQ, id: "new", detail: { table: "new" }, created: Date.now() },
  ] };
  const handlers = [];
  const model = { get: (k) => store[k], set: () => {}, save_changes: () => {}, on: (_e, cb) => handlers.push(cb) };
  armTableControl(model, { isConnected: true });
  assert.deepEqual(dispatched, ["new"]);
  store.table_requests = [...store.table_requests, { ...REQ, id: "later", detail: { table: "later" }, created: Date.now() - 60_000 }];
  handlers[0]();
  assert.deepEqual(dispatched, ["new", "later"]); // after the first look everything unseen is handled
  delete globalThis.window;
});
