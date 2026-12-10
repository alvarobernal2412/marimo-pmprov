// Tests of live-restore.ts (recorded chart tabs put back per table through the table channel), run with `npm test`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: [new URL("../src/live-restore.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")],
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "silent",
});
const { LiveRestore, tabsToAdd, storageKeyOf } = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64"));

const tab = (tabName) => ({ tabName, chartType: "bar", config: {} });
const entry = (o) => ({ name: "n", label: "n", kind: "table", cell: "Hbol", objectId: null, chartIndex: null, artifactId: "a", ...o });

// a window whose "marimo" knows the tables given (object-id -> {tabs}) and answers state / chart-tabs
function fakeMarimo(tables, control = true) {
  const target = new EventTarget();
  const log = [];
  const win = {
    addEventListener: (n, l) => target.addEventListener(n, l),
    removeEventListener: (n, l) => target.removeEventListener(n, l),
    dispatchEvent: (e) => target.dispatchEvent(e),
    tables,
    sent: (name) => log.filter(([n]) => n === name).map(([, d]) => d),
  };
  if (control) win.__marimoTableControl = { version: 1 };
  const reply = (d) => target.dispatchEvent(new CustomEvent("marimo:table-reply", { detail: d }));
  target.addEventListener("marimo:table-state", (e) => {
    log.push(["marimo:table-state", e.detail]);
    const t = win.tables[e.detail.table];
    reply(t ? { requestId: e.detail.requestId, ok: true, tabs: t.tabs, view: {} } : { requestId: e.detail.requestId, ok: false, error: "no such table" });
  });
  target.addEventListener("marimo:chart-tabs", (e) => {
    log.push(["marimo:chart-tabs", e.detail]);
    reply({ requestId: e.detail.requestId, ok: !win.failAppend, ...(win.failAppend ? { error: "nope" } : {}) });
  });
  return win;
}

test("tabsToAdd keeps recorded order and skips present names", () => {
  assert.deepEqual(tabsToAdd([tab("a"), tab("b"), tab("c")], [tab("b")]).map((t) => t.tabName), ["a", "c"]);
});

test("only the missing tabs are appended, once per table on this page", async () => {
  const win = fakeMarimo({ "Hbol-0": { tabs: [{ tabName: "Bar Chart" }] } });
  const lr = new LiveRestore(win);
  const e = [entry({ name: "fines", objectId: "Hbol-0" })];
  const charts = { fines: [tab("Bar Chart"), tab("Line Chart")] };
  assert.deepEqual(await lr.run(e, charts), ["fines"]);
  const sent = win.sent("marimo:chart-tabs");
  assert.deepEqual(sent.map((d) => d.tabs.map((t) => t.tabName)), [["Line Chart"]]);
  assert.equal(sent[0].mode, "append");
  assert.equal(sent[0].select, false);
  assert.equal(sent[0].table, "Hbol-0");
  assert.deepEqual(await lr.run(e, charts), []);
});

test("a table not mounted yet is tried again on the next run", async () => {
  const win = fakeMarimo({});
  const lr = new LiveRestore(win);
  const e = [entry({ name: "fines", objectId: "Hbol-0" })];
  const charts = { fines: [tab("Bar Chart")] };
  assert.deepEqual(await lr.run(e, charts), []);
  win.tables["Hbol-0"] = { tabs: [] };
  assert.deepEqual(await lr.run(e, charts), ["fines"]);
  assert.equal(win.sent("marimo:chart-tabs").length, 1);
});

test("two tables of one cell get their own tabs", async () => {
  const win = fakeMarimo({ "Hbol-0": { tabs: [] }, "Hbol-1": { tabs: [] } });
  const lr = new LiveRestore(win);
  const e = [entry({ name: "events", objectId: "Hbol-0" }), entry({ name: "cases", objectId: "Hbol-1" })];
  const names = await lr.run(e, { events: [tab("E")], cases: [tab("C")] });
  assert.deepEqual(names.sort(), ["cases", "events"]);
  const byTable = Object.fromEntries(win.sent("marimo:chart-tabs").map((d) => [d.table, d.tabs.map((t) => t.tabName)]));
  assert.deepEqual(byTable, { "Hbol-0": ["E"], "Hbol-1": ["C"] });
});

test("a table with nothing missing is marked done without sending", async () => {
  const win = fakeMarimo({ "Hbol-0": { tabs: [{ tabName: "Bar Chart" }] } });
  const lr = new LiveRestore(win);
  const e = [entry({ name: "fines", objectId: "Hbol-0" })];
  assert.deepEqual(await lr.run(e, { fines: [tab("Bar Chart")] }), ["fines"]);
  assert.equal(win.sent("marimo:chart-tabs").length, 0);
});

test("entries without an object id or recorded tabs are skipped", async () => {
  const win = fakeMarimo({ "Hbol-0": { tabs: [] } });
  const lr = new LiveRestore(win);
  assert.deepEqual(await lr.run([entry({ name: "x" }), entry({ name: "y", objectId: "Hbol-0" })], {}), []);
  assert.equal(win.sent("marimo:table-state").length, 0);
});

test("nothing is sent without the table control", async () => {
  const win = fakeMarimo({ "Hbol-0": { tabs: [] } }, false);
  const lr = new LiveRestore(win);
  assert.deepEqual(await lr.run([entry({ name: "fines", objectId: "Hbol-0" })], { fines: [tab("A")] }), []);
  assert.equal(win.sent("marimo:table-state").length, 0);
});

test("storageKeyOf prefers the table's own entry and falls back to the cell's", () => {
  assert.equal(storageKeyOf("Hbol-1", "Hbol", new Map([["Hbol", []]])), "Hbol");
  assert.equal(storageKeyOf("Hbol-1", "Hbol", new Map([["Hbol", []], ["Hbol-1", []]])), "Hbol-1");
  assert.equal(storageKeyOf("Hbol-1", "Hbol", new Map()), "Hbol-1");
  assert.equal(storageKeyOf(null, "Hbol", new Map([["Hbol", []]])), "Hbol");
  assert.equal(storageKeyOf(null, null, new Map()), null);
});

test("a table that keeps refusing the tabs is given up after a few tries, while an unmounted one is retried", async () => {
  const win = fakeMarimo({ "Hbol-0": { tabs: [] } });
  win.failAppend = true;
  const lr = new LiveRestore(win);
  const e = [entry({ name: "fines", objectId: "Hbol-0" })];
  for (let i = 0; i < 8; i += 1) assert.deepEqual(await lr.run(e, { fines: [tab("A")] }), []);
  assert.equal(win.sent("marimo:chart-tabs").length, 3);
});
