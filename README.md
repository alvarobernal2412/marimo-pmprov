# marimo-pmprov

A marimo `anywidget` plugin that gives process-mining analysts a git-style
"Source Control" sidebar for analytic provenance and annotation: a curated
commit rail, a Miller-columns provenance tree with tag/artifact filters and
an inline inspector, and a read-only Reviewer mode with tag-based state
restore.

The widget is decoupled from the `pmprov` library: it runs out of the box
against a `MockProvenanceSource` shaped like pmprov's real model (see
`provenance_widget/interfaces.py`), so `pmprov` is only needed to record and
replay real analyses (`pip install "marimo-pmprov[pmprov]"`).

## Install

```bash
pip install marimo-pmprov
pip install "marimo-pmprov[pmprov]"   # adds pmprov >= 0.9 (Python 3.13+) for real recording and replay
```

Latest development version:

```bash
pip install "marimo-pmprov @ git+https://github.com/alvarobernal2412/marimo-pmprov.git"
```

Or, for local development:

```bash
git clone https://github.com/alvarobernal2412/marimo-pmprov.git
cd marimo-pmprov
pip install -e ".[dev]"
```

This installs the widget with its `MockProvenanceSource` demo backend. See
`examples/demo_notebook.py` for a full runnable notebook (run it with
`marimo edit examples/demo_notebook.py`).

## Quickstart

```python
import marimo as mo
from provenance_widget.mock_source import MockProvenanceSource
from provenance_widget.widget import ProvenancePanel

panel = ProvenancePanel(source=MockProvenanceSource(), mode="analyst")

# mo.sidebar(...) must be the last bare expression in its own cell to render —
# it cannot be assigned to a variable and displayed from a different cell.
mo.sidebar(panel.sidebar())
```

The persona is chosen when the panel is created and can't be changed from
the UI: `ProvenancePanel(mode="analyst")` (annotates; `"student"` still works
as a deprecated alias) or `mode="reviewer"`.

The sidebar is one **Annotations** tab. A **Tree** tab is available too, but
only if you opt in when creating the panel with `ProvenancePanel(show_tree=True)`;
it can't be switched on from the UI. With only one tab, no tab bar is shown.

- **Annotations** — a chronological list (oldest first, each with a small
  timestamp). *Analyst*: a composer at the top (pick a notebook output as the
  target, or clear it to annotate the whole analysis, which attaches to the
  latest state), plus edit and delete icons on each annotation (written
  through to the source when it supports `update_annotation` /
  `remove_annotation`, as `PmprovAdapter` does). *Reviewer*: read-only, with a
  **Replay** button on every annotation.
- **Tree** (opt-in) — a Miller-columns view of the full provenance history,
  with filter chips for tags and linked artifacts and an inline inspector.

#### Reviewer replay

Reviewers get a debugger-style stepper (First / Back / Next / Latest, or the
left/right arrow keys when it is focused) at the top of the Annotations and
Tree tabs. Back/Next walk the provenance tree, Next remembers the branch you
stepped back from (redo), and a branch picker appears where the analysis
forks. **Latest** follows the most recent recorded state as the analysis
grows. From Python: `panel.cursor_state_id`, `panel.latest_state_id`,
`panel.go_to(state_id)`, `panel.go_latest()`, and `panel.widget.replay`
(`{"stateId", "params", "isLatest"}`) for notebook cells that want to react.

#### Replay renders the whole notebook

With a `PmprovAdapter` source, stepping (or clicking **Replay** on an
annotation) can re-render the notebook as it stood at that state, from
pmprov's recorded snapshots. Wire it up in three steps:

```python
# 1. bind the replay cursor to a marimo state (a reviewer starts at the latest recorded state)
get_cursor = panel.reactive_cursor(mo.state)

# 2. one cell turns the cursor into a snapshot of every variable at that state
snap = panel.snapshot(get_cursor())

# 3. display cells read from it; `live` is used when there is no snapshot (analysts)
df = snap.get("by_activity", by_activity)      # None = nothing to show at this step
mo.stop(df is None, mo.md(snap.missing("by_activity")))   # "not computed yet" or "not stored by pmprov"
mo.callout(mo.md(snap.banner()))               # "Snapshot of the analysis after ... (step n)"
```

Values load lazily, one variable at a time, from pmprov's recorded state
(`restore_state(names=...)`, cached per artifact version). Treat them as
read-only. It works with any pmprov. **pmprov >= 0.9.0 is recommended**: 0.8+
records exactly which variable was bound to which artifact at every state, and
0.9 also tracks plain aliases (`df = other`) and objects changed through another
variable (`ax.bar(...)` changing `fig`). With an older pmprov, or for histories
recorded before 0.8, each variable is rebuilt from the step that last assigned
it: exact for what pmprov tracked, but slower and blind to those two cases.

Keep computing and displaying in separate cells: a display cell that also
computed would re-run, and re-record a step, every time the reviewer steps.
See `examples/annotate_notebook.py`.

To have pmprov track a notebook while you use it, start marimo through the
launcher; plain `marimo run` / `marimo edit` do not apply pmprov's patch (marimo
loads a notebook by parsing it, so the notebook's own top-level patch never runs):

```bash
python -m provenance_widget.marimo_launcher run notebook.py
python -m provenance_widget.marimo_launcher edit notebook.py --omit my_helper
```

It leaves the widget's own calls and common marimo UI calls out of the
provenance tree; `--omit NAME` adds more. Viewing is read-only: nothing is checked out and no new
steps are recorded.

### Tagging notebook outputs so they can be picked

Any table or chart you want the sidebar's "Anchor" picker (and
the hover "+" gutter affordance) to be able to target needs to be wrapped
with `show_table` / `show_chart`:

```python
from provenance_widget.display import show_table, show_chart

# tables — picking refines down to a specific cell or column automatically
annotated_table = show_table(
    mo.ui.table(my_dataframe), artifact_id="art-event-log", artifact_name="event_log.csv"
)
annotated_table
```

```python
# charts — matplotlib figures work via mo.as_html; any renderer that
# produces an mo.Html works the same way (Altair, Plotly, etc.)
import matplotlib.pyplot as plt

fig, ax = plt.subplots()
my_dataframe.groupby("activity")["duration"].mean().plot.bar(ax=ax)

bar_chart = show_chart(mo.as_html(fig), artifact_id="art-duration-bar", artifact_name="Chart_DurationByActivity")
bar_chart
```

`show_chart` works with any `mo.Html`-producing visualization, for example:

| Visualization | How to produce the `mo.Html` |
| --- | --- |
| Bar chart | `mo.as_html(fig)` from a matplotlib `ax.bar(...)` / `.plot.bar()` figure |
| Line chart | `mo.as_html(fig)` from a matplotlib `.plot.line()` figure |
| Scatter plot | `mo.as_html(fig)` from a matplotlib `ax.scatter(...)` figure |
| Histogram | `mo.as_html(fig)` from a matplotlib `ax.hist(...)` figure |
| Heatmap | `mo.as_html(fig)` from a matplotlib `ax.imshow(...)` figure |

See `examples/demo_notebook.py` for all five wired up against the same
dataset.

#### Anchoring part of a process map

On a Plotly Sankey (such as a Linear Continuous Process Mapper map shown with
`show_chart`), Anchor pins a single node (recorded by its label) or link
(recorded as `source -> target (label)`). A map that stores its traces in the
`meta` of its Sankey trace (`{"lcm": {"traces": [...]}}`) also offers whole
traces where they end. The part of a node that no link leaves from holds the
cases that end there; while Anchor is armed, thin lines cut it into one segment
per stored trace that ends at that node (most frequent at the top, sized by
their cases but at least 6 px, in a part at least 8 px high; when not all fit,
the most frequent ones get a segment). The pointer over a segment picks that
trace (`trace A → K → L → Z`); anywhere else on a node picks the node, and Alt
picks the node also over a segment. The map shows what a click would pick, with
a label by the pointer. On Replay, and while stepping
through the recorded analysis, the pinned node, link or trace keeps its colour
and the rest of the map is faded until you click or press Escape; the PDF report
draws it in colour with the rest faded. A trace the map does not store, or one
that cannot be told on the page, marks the whole map instead.

#### Anchoring part of any other Plotly chart

On any other Plotly figure, Anchor pins a legend entry, a bar, a heatmap tile or a line:

| kind | recorded as | in the report |
|---|---|---|
| legend entry | `series A_Pending` | `series A_Pending`, the other traces faded |
| bar | `bar 2016-03-07 (A_Pending) = 412` | `bar 2016-03-07 of A_Pending, 412`, the bar in colour, the rest faded |
| heatmap tile (a day of a calendar) | `tile 2016-03-07 = 412` (the first two values of the tile's `customdata`, else `x, y = z`) | `day 2016-03-07, 412`, a rectangle round the tile |
| line of a line chart | `line Application_12` (the `customdata` of its points) | `case Application_12`, the line thick in amber |

The text is built from the figure and never parsed back, so names with ` = ` or brackets work; when two parts have the same text, or the
part is not there (its trace is hidden, or it is outside the zoomed range of a recorded view), the whole chart is marked instead.

## Charts built in marimo's Visualize tab

marimo draws the chart builder behind a table's **Visualize** button in the browser and keeps it there, and it offers the button only
in edit mode. `ProvenancePanel(..., capture_charts=True)` shows it in an app too and records what the analyst builds:

```python
panel = ProvenancePanel(source=PmprovAdapter(rt), mode="analyst", capture_charts=True)
```

Tables made with `show_table` (or any table inside one) are covered. Once a chart has been left alone for about a second it becomes a
step `visualize_chart` of the history, with a picture of the chart and its settings: the chart type, and per axis the column,
aggregation, data type, sort, bin step and maximum bins; the Style tab (title, grid lines, axis labels, width, height, colour);
faceting and tooltips. Any change to one of them is a new step. While a field such as the bin step or the title is being typed in,
nothing is recorded: marimo applies the value and redraws the chart when the field is left, and only then is the picture taken. It can
then be anchored like a table or a map, it is drawn in the PDF, and a reviewer notebook can show the charts up to the replay cursor:

```python
from provenance_widget.display import show_recorded_charts

show_recorded_charts(adapter, cursor_state)  # the charts recorded up to the step the reviewer is on
```

A source opts in by having `record_chart(artifact_id, artifact_name, settings, png=None)` (and, to take part in restoring below,
`builder=None` and `charts_to_restore()`); `PmprovAdapter` has them. The watcher reads the headings and labels of marimo's chart
builder and marimo's saved state of the chart tab (the Style tab and folded sections are not on the page), so a marimo upgrade that
changes either stops charts from being recorded, or some of their settings (nothing else breaks): re-check after upgrading marimo.

### Resuming in another browser

marimo keeps the chart builder of each table only in the browser (`localStorage`, under `marimo:charts:v2:<notebook file>`), so a
browser that has never seen the analysis (another computer, another port, cleared site data) opens every table with an empty builder
even though the history recorded each chart. With `capture_charts=True` the panel therefore keeps marimo's own saved tabs of the
table's cell with each recorded chart, and on a resumed history (`init_marimo(..., fresh=False)`) hands them back to the page, which
writes them where marimo reads them and **reloads the page once**: marimo reads that storage when the page starts. The charts then
open as the analyst left them, in the live builder, not as pictures. It does nothing when the browser already has those tabs, which is
the normal case, never overwrites a tab the browser already has, and never reloads twice for the same charts in one tab.

Charts recorded before this existed carry no builder state and are not restored (a reviewer still sees them). The state is marimo's
own config, so a marimo upgrade that changes its storage format makes the restore a no-op rather than an error.

## Hosting the panel

A host that already names the page's tables and charts can pass those names in instead of letting the panel work them out:

```python
panel = ProvenancePanel(source=PmprovAdapter(rt), mode="analyst", host_names=True)
panel.set_artifact_map([
    {"name": "orders", "label": "orders", "kind": "table", "cell": "cell_3",
     "objectId": "obj-1", "chartIndex": None, "artifactId": "a1"},
    {"name": "orders-chart#1a2b3c4d", "label": "orders-chart#1a2b3c4d", "kind": "chart", "cell": "cell_3",
     "objectId": "obj-1", "chartIndex": 0, "artifactId": "a2"},
])
panel.set_snapshot_provider(provider)  # optional: answers "what does this anchor look like?"
```

`name` is the key: the plain name for a written or assigned name, `<name>#<8 hex>` for a name that drifts (the sidebar shows the part
before the `#`). `objectId` and `chartIndex` may be `None`. `provider(name) -> dict | None` is called with the artifact's key when a
named anchor is picked; `None` means no picture. With `host_names=True` the recorded Visualize tabs are restored per table without a
reload. Per-table charts need moprov's patched marimo; in stock marimo the tables of a cell share their charts as before. With
`host_names=True` and no map nothing is named and the reload-based chart restore is off; without `host_names` the panel behaves as before.

## Chat drawer

`ProvenancePanel(..., chat=provider)` adds a chat drawer on the right edge of the page (it narrows the notebook rather than covering it)
for an agent working beside the analyst. The provider is any object with `attach(panel)`, `send(text)`, `stop()`, `set_model(name)`,
`set_unlocked(cell_ids)` and `note_changed(annotation_id, text)`, and reports through `panel.chat_add`, `chat_live`, `chat_status`,
`chat_config` and related methods; see `ChatProvider` in `provenance_widget/interfaces.py`. Cells carry lock icons (`lock_ui="cells"`) that
choose what the agent may use. Steps and annotations of an AI agent get an `AI` badge; its annotations are edited and deleted in the step's inspector
or in the chat. An agent's annotation is a suggestion until the analyst confirms it: only confirmed ones are part of the Annotations tab and
the PDF (see below).

### The analyst stays the author

Five parts of the drawer keep the analyst in charge of an analysis an agent helps with. Each is optional for the provider: one that does not
implement the method is simply not asked, and the matching control does nothing it cannot back.

- **Framing.** The empty chat shows an "Ask the agent for help" card: the composer, then an optional Context (what the agent should know: goal,
  assumptions, background) and Attach files (or drop files on the card).
  Files are `.txt`, `.md`, `.markdown` or `.pdf`, at most 10 files of 10 MB each (checked in the browser and again in the panel), and a
  file's name is reduced to letters, digits, spaces, `.`, `_`, `-`, `(` and `)` (at most 100 characters) before it is sent. After the first
  message the composer moves back to the bottom of the drawer, the card becomes a Context chip under it, and the list starts with a
  read-only "Context" block that shows the context text and the file names (also for a reviewer). The header's New conversation button starts a fresh one after a one-step
  confirmation (not while the agent works). Provider methods: `set_framing(context)`, `add_context_file(name, data)`,
  `remove_context_file(name)` and `new_conversation()`; the provider answers with `panel.chat_set_framing({"context", "files"})`
  and a file shows as "adding..." until that framing lists it. Uploaded files stay where the provider keeps them and may be sent to the
  model provider when the agent reads them.
- **Plan first.** A "Plan first" switch under the composer (shown when the provider reports `plan_first` through
  `chat_config(..., plan_first=...)`) makes the agent answer with a plan, shown as an item with the role `plan` and a `state` (`open`,
  `approved`, `replaced`): a card with Go and Change. Provider methods: `set_plan_first(on)` and `approve_plan(item_id)`.
- **Decisions in the record.** Undo on the banner of an edited cell asks for an optional reason (a field with Undo and Cancel; Enter undoes,
  Escape cancels) and the panel calls `undo_edit(cell_id, reason)`; a provider whose `undo_edit` takes the cell only still works. Keep is
  unchanged.
- **Suggestions and confirmation.** An agent's annotation shows as a "Suggestion" with a Confirm button, in the chat and in the inspector's
  "Agent annotations" group. Confirming it (provider method `note_confirmed(annotation_id)`, source method `confirm_annotation(annotation_id)`;
  `PmprovAdapter` keeps it in `note_confirmed.json` next to the database) adds it to the Annotations tab and the PDF as "Agent, confirmed
  by <analyst>". The PDF names the author of every annotation. The Confirm button of the inspector works without a chat provider, and a
  source without `confirm_annotation` confirms nothing.
- **Since you left.** The provider can add an item with the role `summary` (`text`, `lines`, `since`, `ask`) when the analyst returns to a
  notebook; it shows as a quiet card, and with `ask` it offers "Ask the agent for a summary", which sends a fixed question through the
  normal send path.

## Export the annotations as a PDF

In analyst mode the Annotations list has an **Export PDF** button. It saves a
report (title, summary, numbered entries, captioned tables and figures, set in
Source Sans) with the annotations in the order they were written. Each
entry has the note, its tags, the step number and operation, the settings in
force, and the output it targets, drawn as the analysis showed it at that step:
a table for a DataFrame, an image for a matplotlib, Altair or Plotly figure
(Plotly needs `kaleido`). Outputs are read from pmprov's recorded state, so
they are the values at that step, not the current ones.

```bash
pip install "marimo-pmprov[pdf]"
```

From Python: `panel.export_pdf("report.pdf")`.

## Connecting a real pmprov-backed history

The widget only depends on the `ProvenanceSource` protocol
(`provenance_widget.interfaces.ProvenanceSource`) — it never imports
`pmprov` directly. To back the sidebar with a real `pmprov.AnalysisHistory`
instead of mock data:

1. Implement a `PmprovAdapter` class with a `get_tree(self) -> ProvenanceTree`
   method that translates `AnalysisHistory.list_states()` /
   `ProvenanceTracker` data into the `ProvenanceTree` dataclasses in
   `provenance_widget/interfaces.py` (field names already mirror pmprov's
   model, per pmprov's `MODEL.md`). `Annotation`/`Tag` are new concepts not
   present in pmprov — the adapter is where you decide how they're sourced
   or persisted against a real history.
2. Install `pmprov` alongside this package. PyPI doesn't allow published
   packages to declare a direct VCS dependency, so there's no `pmprov`
   extra — install it separately:

   ```bash
   pip install marimo-pmprov "pmprov @ git+https://github.com/alvarobernal2412/pmprov.git@main"
   ```
3. Pass your adapter instead of `MockProvenanceSource` to `ProvenancePanel`.

## Moving a stored history to another machine

A pmprov history is a folder (`provenance.db` plus `artifacts/`) and can be downloaded from a hosted notebook such as molab
and opened locally. pmprov stores the absolute path of every artifact file, so a copied folder points at the old machine's
folders: the tree and the notes open, but maps and tables cannot be restored until the stored paths are re-pointed.
[guides/portable-provenance.md](guides/portable-provenance.md) explains the problem, gives the short fix and lists the steps.

## Development

```bash
pip install -e ".[dev]"
pytest

cd frontend
npm install
npm run build   # or: npm run watch
```

## License

Apache License 2.0, see [LICENSE](LICENSE). The Source Sans fonts bundled for the PDF export keep their own license
(SIL Open Font License), see [provenance_widget/fonts/LICENSE.txt](provenance_widget/fonts/LICENSE.txt).
