# Changelog

## 0.21.3

### Changed
- **An anchor whose name is absent reads "not shown now".** A chip said "not found" when its table or chart is not shown by a
  cell that has run in this kernel. That is also the case before the cells have run after a page load, and after the notebook went
  back to an earlier version, so the wording no longer says the table is gone.

## 0.21.2

### Fixed
- **The annotation form has the sidebar's background.** It was white (slate in dark mode) on a sidebar of another colour; it is
  transparent now, so it shows whatever background the host gives the sidebar.

## 0.21.1

### Changed
- **A refresh of the tree opens one connection.** The graph of the history is read on the connection of the first run of reads, and
  the wait for the tracker's writer (`settle`) opens none with pmprov 0.12.1 (`storage.settle()`). Before, a refresh after a few
  new steps opened three. With an older pmprov nothing changes.

## 0.21.0

### Changed
- **A long history opens faster.** The charts recorded for the tables (`chart_tabs_by_table`, `charts_to_restore`) are read from
  the chart steps and the removals alone. Before, the tree of the whole history was built for it, one read per step, on the thread
  that asked: the first table of a history of 40 steps waited about 6 s.
- **The tree is read on a few connections.** With pmprov 0.12 the reads of a tree build share connections, 25 reads at a time
  (`storage.reading()`), where each read opened its own before (about 0.1 s each on DuckDB). With an older pmprov nothing changes.

## 0.20.0

### Added
- **A host can name the tables and charts.** `ProvenancePanel(..., host_names=True)` takes the names of the page's tables and charts
  from the host (moprov, say) instead of working them out from the cells. The host gives the map with `panel.set_artifact_map(entries)`,
  one entry per table or chart: `{"name", "label", "kind": "table" or "chart", "cell", "objectId", "chartIndex", "artifactId"}`. The
  `name` is the key (a name that drifts carries `#<8 hex>`; the sidebar shows the part before the `#`). The frontend tags the named
  elements, and the new traits `host_names`, `artifact_map` and `charts_by_name` carry it. With `host_names=True` and no map nothing is
  named and the reload-based chart restore is off; without `host_names` the panel behaves as before.
- **Recorded Visualize tabs come back per table, live.** With `host_names` on, the charts recorded for each table are restored through
  the patched marimo's table channel without reloading the page, with capped retries. Chart capture reads marimo's saved tabs by a
  per-table key (the object id, else the cell id). `PmprovAdapter.chart_tabs_by_table()` and `display.written_name(table)` support
  it. Per-table charts need moprov's patched marimo; in stock marimo the tables of a cell still share their charts, and without
  `host_names` the localStorage write and one reload work as before.
- **Pictures on pick.** Picking a host-named anchor asks the kernel for its picture: `ProvenancePanel.set_snapshot_provider(provider)`
  sets who answers (the `snapshot_request` and `snapshot_reply` traits carry the question and the answer).

## 0.19.0

### Added
- **A chat drawer, for any agent that implements a small protocol.** `ProvenancePanel(..., chat=provider)` adds a drawer on the right
  edge of the page and looks like a chat assistant: your messages in a bubble, the agent's text as light Markdown (bold, italic, code, fenced
  code with a copy button, lists), one composer with a Send button that becomes Stop while the agent works, and a model chip and a lock
  chip under it. It opens on its own when there is a
  conversation, remembers whether it was open for each notebook, and narrows the notebook page instead of covering it (on a window under
  900 px wide it overlays the page). The panel knows nothing about what is behind it. The provider is any object with `attach(panel)`
  (called once, at the end of the panel's construction), `send(text)`, `stop()`, `set_model(name)`, `set_unlocked(cell_ids)` and
  `note_changed(annotation_id, text)`; `ChatProvider` in `provenance_widget.interfaces` documents them. It reports back through
  `panel.chat_set_items(items)`, `chat_add(item)` (the same id replaces an item), `chat_live(item_id, text)` for the message being
  written, `chat_status(status, note)`, `chat_config(models, model, lock_ui, cells, notice)` and `chat_set_unlocked(cell_ids)`, from any
  thread. Items are messages of the analyst and of the agent, the tool calls of one turn folded into one line ("Worked through 8 steps", with a
  spinner and the current action while the agent works; opened, one short line per step, refused and failed ones marked and counted, the
  raw call a click further), notices and annotations. Without `chat=` the panel is as before and no drawer appears.
- **A provider can drive the page's tables.** `ProvenancePanel.table_request(kind, detail, timeout=30, actor=None)` returns a Future (any thread, never blocks) and asks the page to set a `mo.ui.table`'s search, sort and filters (`view`), add, replace or remove Visualize chart tabs (`chart_tabs`), or read them (`state`), through the window events of a marimo whose frontend has the table control patch; a page of a stock marimo answers `{"ok": False, "error": "unavailable"}` (nothing was done), no page in time `{"ok": False, "error": "no answer"}` (a busy kernel may only be slow to deliver: the change may have been applied; a late reply of a chart request still marks the chart as the actor's). What the page answers is bounded and typed. With an `actor`, the chart that a successful `chart_tabs` request adds is recorded as that actor's step (`PmprovAdapter.record_chart` takes an optional `agent`), not the analyst's. See `TableControl` in `provenance_widget.interfaces`.
- **A chart tab removed through `table_request` stays removed.** A successful `chart_tabs` request with `mode: "remove"` calls the source's optional `forget_chart_tabs(tab_names, tables, cell)`; `PmprovAdapter` records a `remove_chart_tabs` step and stops restoring those tabs (`chart_restore`, and after a restart), so an undone agent chart does not come back.
- **The agent's table changes get Keep and Undo in the chat.** A provider lists them with `panel.chat_set_table_edits([{"id": "table:<change>", "kind", "label"}])` (the `table_edits` trait; at most 50 entries, labels cut at 200 characters) and the drawer shows one row each in a strip above the composer, in edit mode and in app mode. Keep and Undo (Undo asks for an optional reason first, at most 500 characters) send the same `edit_keep` / `edit_undo` requests as the cell banner, with the id in `cell_id`, so they reach the provider's `keep_edit(id)` and `undo_edit(id, reason)`. Both wait while the agent works.
- **Edits of the agent are marked in the cell.** A cell the agent changed shows a banner above its code, "Edited by the agent" with the
  removed and added lines (a compact diff), or "Added by the agent", with Keep and Undo, and a thin accent bar on its left edge until the
  analyst decides; both wait while the agent works. The provider lists the pending edits with `panel.chat_set_cell_edits(edits)` (the
  `cell_edits` trait, `{cell_id, kind, before, after}` entries); the buttons send the request kinds `edit_keep` and `edit_undo`, which
  call the optional provider methods `keep_edit(cell_id)` and `undo_edit(cell_id)`. App mode has no code editors and shows nothing.
- **Lock icons on the cells.** With `lock_ui` set to `cells` in `chat_config`, every cell of the notebook gets a small lock icon that
  opens or locks it for the agent, and the drawer offers Unlock all and Lock all. Cells are locked unless unlocked. When the page shows
  no cell to put icons on, a checklist of the cells in the drawer does the same. `all_locked` shows one line saying that all cells are
  locked (as in an app) and `off` shows nothing. A click only asks the provider (`set_unlocked`); the icon changes when the provider
  answers with `chat_set_unlocked`. The icons are disabled while the agent is working.
- **Steps and annotations of an AI agent are marked.** A step made by an AI agent shows an `AI · <model>` badge on its card in the tree and in
  the inspector, and so does each of its annotations. `Agent.model` and `ProvenanceNode.agent` carry it; a history that does not record the agent
  or the model reads as before. `PmprovAdapter` takes the author of an annotation from its `agent_id`, so an annotation written by an agent is no longer
  shown as the fixed author.
- **Agent annotations can be edited and deleted.** They appear in the step's inspector, under the annotations of people, in an "Agent annotations" group with
  Edit and Delete (the same write-through as any annotation). An edited agent annotation says "edited by the analyst"; the adapter keeps this in a
  small `note_edited.json` next to the database, as it does for `note_tags.json`, only for annotations of an AI agent and only when the text
  really changed. In the chat, an annotation the agent wrote has the same Edit and Delete, and an edit or a delete made in either place reaches
  the other and the provider (`note_changed`).
  Editing an annotation back to its old text does not clear the mark. `PmprovAdapter.update_annotation` (and so `panel.update_annotation`) now leaves an
  annotation's tags as they are when the dict has no `tags` key; with the key, as before, the tags are replaced.
- `PmprovAdapter.invalidate_annotations()` drops what the adapter has read of the annotations, so an annotation written straight through the
  tracker (by an agent, say) shows up on the next read.
- **The analyst can frame a conversation.** The empty chat shows an "Ask the agent for help" card: the chat composer itself (the same textarea
  and send button, so the first question is typed there), then an optional Context field (what the agent should know: goal, assumptions,
  background) and Attach files (also by dropping files on the card). Once the first message is sent the composer slides back to the bottom of
  the drawer (a transform-only animation of about 240 ms, none with reduced motion) and the card fades away; the Context chip under the
  composer then opens the Context field and the files in a popover. The message list starts with a read-only "Context" block (the text
  with its line breaks, clamped to a few lines with Show more / Show less, and the names of the attached files) that always shows the
  current framing, also for a reopened conversation and in reviewer mode, and is absent when the framing is empty. Files are `.txt`, `.md`, `.markdown` or `.pdf`, at most 10 files of 10 MB each (checked in the browser and again in the panel);
  each shows as "adding…" until the provider's framing lists it, and has a Remove button. The header has a New conversation button with a
  one-step confirmation, refused while the agent works. Panel side: the `chat_framing` trait, `panel.chat_set_framing(framing)`, the
  request kinds `framing`, `context_add` (base64 in the browser, bytes for the provider), `context_remove` and `new_conversation`, and the
  optional provider methods `set_framing(context)`, `add_context_file(name, data)`, `remove_context_file(name)` and
  `new_conversation()`; a provider without them is simply not asked, and a reviewer cannot use them. File names are reduced by one rule (the part after the last slash,
  letters, digits, spaces, `.`, `_`, `-`, `(` and `)` only, at most 100 characters, a known lower-case extension) before the browser sends a file and
  again in the panel, which also refuses an eleventh file and any change while the agent works. The framing is `{"context", "files"}` (an older one with a question and assumptions reads as both texts joined by a blank line), and the provider's echo never overwrites the Context field while it has the focus or holds text not sent yet. A file row also says "reading…" while the provider extracts the text of a PDF (`text_chars` null), "long file, only the first part is readable" (`truncated`) and "no text could be read".
- **The agent's plan is shown before it acts.** A "Plan first" switch under the composer (offered when the provider reports `plan_first` in
  `chat_config`, and off for a reviewer) makes the agent answer with a plan that shows as a Plan card: the plan as light Markdown with Go
  and Change. Go (request kind `plan_go`, provider method `approve_plan(item_id)`) lets the agent carry it out; Change puts the focus in the
  composer. The buttons wait while the agent works; an approved or replaced plan says so quietly and has no buttons. Panel side: the item
  role `plan` with `state` (`open`, `approved`, `replaced`), `chat_config(..., plan_first=...)`, the request kind `plan_first` and the
  optional provider method `set_plan_first(on)`.
- **Undo asks why.** The first click on Undo in the banner of an edited cell shows a field ("Why? (optional)") with Undo and Cancel; Enter
  or the second click undoes, Escape cancels, and a banner that is redrawn meanwhile keeps what was typed. The request `edit_undo` carries
  `reason` (trimmed, at most 500 characters, "" when none) and the panel calls `undo_edit(cell_id, reason)`; a provider whose `undo_edit`
  takes the cell only is still called with the cell only. Keep is unchanged.
- **An agent's annotation is a suggestion until the analyst confirms it.** In the chat the card is labelled "Suggestion" and has a Confirm
  button next to Edit and Delete; confirmed, it reads "Annotation, confirmed" and the button is gone (an edit afterwards keeps it
  confirmed). The inspector's "Agent annotations" group has the same Confirm button and says whether each annotation is confirmed. A
  confirmed annotation joins the Annotations tab, its count and the cards' counts, and the PDF, marked "Agent, confirmed by <analyst>";
  an unconfirmed one stays out of all of them. The PDF now names the author of every annotation. `PmprovAdapter.confirm_annotation(id)`
  keeps who confirmed it and when in a small `note_confirmed.json` next to the database (like `note_edited.json`; only for annotations of
  an AI agent, and the first confirmation stays), read back as `Annotation.confirmed` (`{"by", "time"}`, serialized as `confirmed`).
  Panel side: the request kind `note_confirm` (from the chat and from the inspector), the optional source method `confirm_annotation(id)`
  and the optional provider method `note_confirmed(annotation_id)` (called once, on the request's thread, whether or not the chat has an item for the
  annotation); the chat item gets `confirmed: true`. The inspector's Confirm works on a panel with no chat provider. A source without
  `confirm_annotation` confirms nothing, and a confirmation survives an edit made before it.
- **A summary card when the analyst comes back.** An item with the role `summary` (`{id, role, text, time, lines, since, ask?}`, computed by
  the provider from the history without a model call) shows as a quiet card: its text as the headline, the lines under it and, when
  `ask` is true, the button "Ask the agent for a summary", which sends "Summarise what changed since <since> and what is still open, citing
  the steps." as a normal message. The button waits while the agent works and is not offered to a reviewer.

### Changed
- **The Annotations tab and the PDF hold only the annotations of people and the agent annotations they confirmed.** Annotations of an AI agent are left out of the list, its count and
  order, the Export PDF button and the report, and out of the annotation counts of the cards and the replay bar, until the analyst confirms them. They stay on their steps and
  can be read in the inspector.
- **A Human / AI switch in the Annotations tab.** Once an agent has written an annotation, the header of the list is a switch with
  two counts: Human (the annotations of people) and AI (the agent's: suggestions, with Confirm, and the confirmed ones). A panel with
  no agent annotation keeps the plain "Annotations" title. The PDF and the counts of the cards are unchanged: people's annotations and
  the confirmed ones. `collectAllAnnotations` and `rowsOfView` in `annotations.ts`; the tab switcher is restyled as one track.
- **The chat drawer can be made wider.** Drag its left edge (320 px to 70% of the window); the page keeps making room for it, the
  width is remembered in the browser (`pmprov-chat-width`) and a double-click goes back to 380 px.

## 0.18.0

### Added
- **What a reader does in a Plotly chart can be a recorded step.** `figure_view.FigureViews` reports which legend entries are shown
  (also after a double-click that isolates one) and the axis ranges after a zoom, without drawing the chart again. `view_of`,
  `watched_view`, `with_view` and `last_view` record a view, link the chart to its step and apply it again when the notebook is opened.
- **Parts of a Plotly chart can be anchored, and the PDF marks them.** On a Plotly figure that is not a Sankey, Anchor can pin a legend
  entry (`series A_Pending`), one bar (`bar 2016-03-07 (A_Pending) = 412`), one tile of a heatmap such as a day of a calendar
  (`tile 2016-03-07 = 412`) or one line of a WebGL line chart (`line Application_12`, from the `customdata` of its points). A part is
  recorded by text built from the figure, never parsed back: it is found again by building the text of every part and comparing, so a
  name with ` = ` or brackets is safe, and two parts with the same text mark the whole chart instead. The PDF report draws a bar in its
  own colour with the rest faded, fades the other traces for a legend entry, draws a rectangle round a tile and one thick line over a
  line, and words them (`bar 2016-03-07 of A_Pending, 412`, `day 2016-03-07, 412`, `case Application_12`). A part that is not in the
  picture (its trace is hidden, or it lies outside the zoomed range of a recorded view) marks nothing. The report draws `Scattergl`
  traces as `Scatter`, which a headless Chrome without WebGL can draw.
- **The PDF marks a pinned cell or column of a table.** The table was drawn from its first row and column, without a mark. It is now
  drawn with the rows and columns that hold the pinned cell, when the recorded value is found there.

### Changed
- The picture of a Plotly chart whose vertical legend does not fit its height leaves out the legend entries that are hidden, and is made
  up to 1000 pixels high. The legend was cut off.

### Fixed
- A chart built in Visualize that was annotated before the notebook was opened again came out as the bytes of its picture in the PDF.
- The row of a pinned cell was its position on the page the table showed. It is now counted over all pages of the table and recorded
  as `table row 32, column amount = 30`. Cells recorded as `row 2, ...` by earlier versions are still found on the page that is shown,
  and the PDF does not mark them: their page is not known.

## 0.17.0

### Added
- **A trace of a process map can be anchored where it ends.** A Linear Continuous Process Mapper map that stores its traces (the
  sequences of activities its cases follow, in the `meta` of its Sankey trace) offers them to the picker. The part of a node that
  no link leaves from holds the cases that end there; with Anchor armed, thin lines cut it into one segment per stored trace that
  ends at the node, most frequent at the top, sized by their cases but at least 6 px in a part at least 8 px high (when not all
  fit, the most frequent ones get a segment). The pointer over a segment picks that trace; anywhere
  else a node or link is picked as before, and holding Alt picks the node also over a segment. A trace is recorded by its name
  (`trace A → K → L → Z`). Replay marks all its links and nodes, and the PDF report draws the map with the trace in colour
  (`Marked: trace A → K → L → Z, 2 cases`). A trace the map does not store (a map stores only its most frequent traces), or one
  whose elements cannot be told on the page, marks the whole map, never another trace.
- While Anchor is armed, a map shows what a click would pick: it is marked as a replay would mark it, with a label by the
  pointer (`trace A → K → L → Z · 2 cases`, `node K`, `link ...`).
- Stepping through a recorded analysis in the player points at what the step's annotations are about (all of them together),
  not only at the tables and maps the step drew. A step without annotations is pointed at as before.

### Changed
- A pinned node, link or trace of a map no longer blinks and is not outlined. It keeps its colour, and the
  rest of the map is dimmed, until the reviewer clicks, presses Escape or replays another annotation. A pinned cell or column
  keeps a steady amber outline and fill. A whole table or map still gets the short pulse.
- A long trace name is shown by its first three and last two steps and the number of steps
  (`A → B → C → … (11 steps) … → J → K`) in the picker's label, the Target row, the anchor chip and the report; the whole name is
  kept as recorded and shown on hover.

### Fixed
- In the report's map, links that are not marked were drawn with a thin black outline, and nodes coloured by name (`white`,
  `lightgrey`, `dimgrey`, `black`) all came out grey. Plotly draws link and node outlines with one colour for all, so the marked
  part now stands out by its full colour only, and named colours keep their colour.

## 0.16.0

### Fixed
- **A chart built in Visualize comes back on its own table.** marimo keeps the chart tabs of a table in the browser under the id
  of the table's cell, and an id is the position of the cell: a notebook that gained or lost a cell opened the recorded charts on
  other tables. The recorded tabs are now kept by the name of their table (`artifact_name`), `ProvenancePanel` finds the cell that
  draws each table in the running notebook (`chart_tables.table_cells`) and hands the page the charts by those cells, and a
  browser that saved its tabs under another layout of the notebook has them replaced by the recorded ones (the page is loaded
  again once). Histories recorded before are read as they are: tabs that tables shared (several tables drawn by one cell) go to
  the table they were last changed on.
- **A chart that is only looked at again is not recorded again.** Switching between chart tabs, restarting the notebook or
  reloading the page recorded a new step each time, because the settings on show differed from the last recorded ones. A chart
  whose table has the tabs that were recorded last is now answered with the step that recorded it (it can still be anchored);
  only a real change is a step. The defaults marimo writes into a tab it shows again (sort "ascending", aggregation "none") are
  not a change.
- **The aggregation marimo shows but does not save is kept for every tab.** It was filled in for the tab on show only, so a
  chart recorded later lost the other tabs' "Mean", and a restored chart plotted every value. The recorded tabs now keep it, and
  the page writes it into the browser's saved tabs while it is open, so a restart in the same browser shows the chart as it was
  left without loading the page twice.

### Added
- `provenance_widget.arrangement`: `NodeArrangement` (an anywidget that reports where the nodes of a Plotly Sankey figure were
  dragged to), `watched`, `reported` and `arranged`. Dragging a node happens in the browser only, so nothing was recorded and an
  annotation written after it showed the figure as drawn ("Same as Figure n" in the report). A notebook records the reported
  positions as a step and draws the figure with them. See the module's docstring.
  Until the notebook has drawn a dragged figure again (it may be busy), the page shows what is not recorded yet: **Add** waits
  for it ("Recording…"), and a selection picked in the figure before the drag follows the figure, so the annotation is
  attached to what is on the page, with its picture.
  `watched(..., pictured=False)` is for a notebook that makes no picture of the figure for the page (drawing a Plotly figure
  takes seconds, after every drag): the panel then does not wait for one, and the report draws the figure from the step.
- `provenance_widget.visualize.charts_of_this_layout()`: for a notebook that offers Visualize without a panel, an element that
  makes a browser forget the chart tabs it saved for another layout of the notebook.
- `PmprovAdapter.charts_to_restore(cells=None)`; `ProvenanceWidget.chart_layout` and `chart_restore_ready`;
  `provenance_widget.chart_tables`.

### Notes
- Draw each table in a cell of its own, and call `show_table(..., artifact_name="<name>")` in the cell that shows it: marimo
  keeps the charts per cell, so tables that one cell draws share their charts, and the table's cell is found by that name.
- `table_cells` reads a private part of marimo (the cells of the running notebook). When it cannot, the charts are restored
  under the cell ids they were recorded with, as before.
- `record_chart(..., builder=...)` now returns the recorded step's answer for a chart that is looked at again, where it returned
  None; without `builder` it returns None as before.

## 0.15.0

### Added
- **`Sync` starts clean after a removal of a student's work, by the instructor or by the student.** When the course server
  reports a removal, a folder built on the removed work is set aside (`<folder>.removed-<time>`, never deleted), the notebook
  starts empty and `status.state` is `"removed"`. A save that meets a removal is set aside the same way and is not retried. Work
  begun after the removal is kept and saved on top of it. A second copy of the notebook (another computer) that was not built on
  the removal is set aside too when it next opens, even after the work was saved again, so removed work does not come back.
  Remaining risk: a copy running an older version of this package (0.14.1 or earlier) cannot tell and can still send removed work
  back with its next save.

## 0.14.1

### Fixed
- **Every setting of a Visualize chart is recorded, so an annotation shows the chart as it was.** The bin step, the maximum bins,
  the Style tab (title, grid lines, axis labels, width, height, colour), faceting and tooltips were not read, so changing them
  recorded no step and an annotation anchored to the chart kept the earlier picture, also in the exported PDF. A chart is now
  recorded only after a field being typed in is left, once marimo has redrawn it.

## 0.14.0

### Fixed
- **Saved work is never replaced by a notebook that could not load it.** When the course server could not be reached as a notebook
  opened and the computer had no copy, the notebook started empty and, once the server was back, `Sync` stored that empty history
  over the saved one. A folder with no record of what the server holds is now sent only if the server has nothing. Otherwise
  nothing is sent, `status.state` is `"conflict"` and the message asks for a reload; the reload loads the saved work and keeps what
  was done meanwhile in a folder beside it (`<folder>.unsynced-<time>`).
- **One saver per folder.** `Sync.start()` stops a saver started earlier for the same folder (a notebook cell that ran again left
  two, and each change was then stored twice).
- **A figure whose drawing never finishes no longer blocks the notebook.** Drawing a Plotly figure as an image is given up on after
  `element_snapshot.DRAW_TIMEOUT` (30 s), and later figures are then not tried.

### Added
- `chart_snapshot(figure, artifact_id)` (in `provenance_widget.display`): the picture of a chart as a hidden element of its own.
  Show the chart with `show_chart(...)` without `figure` so it appears at once, and put `chart_snapshot` in a later cell; picking
  the chart finds its picture.

## 0.13.0

### Added
- **The Visualize charts come back when the analysis is resumed in another browser.** marimo keeps the chart builder of a table only
  in the browser, so a new computer, a new port or cleared site data opened every table with an empty builder although the history
  held each chart. `ProvenancePanel(..., capture_charts=True)` now also keeps marimo's own saved chart tabs of the table's cell with
  each recorded chart, and on a resumed history (`fresh=False`) the page writes them back into marimo's storage and reloads once, so
  the charts open in the live builder as the analyst left them. Nothing happens when the browser already has them; a tab it already
  has is never overwritten; it never reloads twice for the same charts in one tab.
- `PmprovAdapter.record_chart(..., builder=None)` and `PmprovAdapter.charts_to_restore()`; `ProvenanceWidget.chart_restore`.

### Notes
- Charts recorded by earlier versions have no builder state and are not restored (reviewers still see them).
- The aggregation the form showed (marimo shows Y as "Mean" by default but saves none until it is chosen, and an entry without it
  reloads as "None") is filled in from the page when the chart is recorded, so a restored chart plots what the analyst saw.
- pmprov stores nested step parameters as text, so the builder state is kept as a JSON string.

## 0.12.0

### Added
- **Charts built in marimo's Visualize tab are part of the history.** `ProvenancePanel(..., capture_charts=True)` does two things:
  it shows marimo's **Visualize** button on tables also when the notebook runs as an app (marimo offers it only in edit mode), and it
  records each chart the analyst builds there as a step (`visualize_chart`): the table it is about, chart type, X, Y, aggregation, sort,
  color and facet, and a picture of the chart. The chart is then an output like any other: **Anchor** it and write an annotation, find
  it as evidence in the **PDF** (the chart is drawn as a figure), and see it again in reviewer mode.
  A chart is recorded once it has been left unchanged for about a second, and not again while it stays as it is.
- `show_recorded_charts(source, state_id)` (and `recorded_charts`) for a reviewer notebook: the charts recorded up to the replay
  cursor, drawn and tagged so that **Jump to anchor** can point at them.
- `PmprovAdapter.record_chart(...)`, the optional source method the panel calls; `enable_chart_builder()` for notebooks that want
  Visualize without a panel.

### Notes
- marimo draws the chart builder in the browser and tells the kernel nothing about it, so the panel watches the page and reads the
  builder's form. If a marimo upgrade changes that page, charts are simply not recorded; nothing else is affected.

## 0.11.1

### Fixed
- The PDF export drew a different table from the one that was targeted, once the notebook had been reopened. A saved annotation kept
  only the name and the step of its target, so the report looked the table up by step; two tables made from one step (a view and the
  full log) were both drawn as the step's own. A saved annotation now keeps the snapshot of a picked table or text. Annotations saved
  before this version carry none and still draw the step's table.

## 0.11.0

### Changed
- The analyst's "Pick" button is now **Anchor**, and the reviewer's "Replay" button on a note is now **Jump to anchor**.

## 0.10.0

### Added
- In reviewer mode, moving the player to a step (or pressing Replay on a note) opens the annotations written at that step and closes
  the others, and the list scrolls to them. The reviewer can still open and close any note by hand; that stays until the player moves
  again.

## 0.9.0

### Added
- The sidebar can be resized. When the panel is in marimo's sidebar, its right edge is a drag handle: hovering shows the resize cursor
  and a line, dragging changes the width (220 px up to 70% of the window), and a double-click goes back to marimo's width. The width is
  remembered in the browser and survives collapsing and reopening the sidebar.

## 0.8.0

### Added
- The player can stand before the first step. **Step 0 (start)** is the state where nothing has been computed yet: First and Back from
  step 1 go there, and Next leaves it for step 1. Step *n* of the player is then the step whose result is on screen, and the first
  Next shows what step 1 made. A notebook that reads `panel.snapshot(...)` sees nothing computed at the start; `INITIAL_STATE` (in
  `provenance_widget.snapshot`) is the id the cursor has there.
- While the notebook catches up with a step, the player says so: a spinner and "Rebuilding the notebook for step n...". The player
  sends a ping (`replay_ping`) right behind the move and the kernel answers it (`replay_pong`) once the redraw is over. A step that
  draws no table or map of its own then says that, so a quiet step does not look like a stuck one.

## 0.7.1

### Fixed
- The PDF export draws a Plotly figure on a machine that has no Chrome browser, such as a hosted notebook. Plotly's image export
  (kaleido) needs Chrome; the export now downloads one the first time it needs it (picking an element never does) and says why when
  it cannot, instead of the misleading "install the kaleido package".

## 0.7.0

### Added
- `ProvenancePanel(empty_hint=...)`: the line the analyst's list shows while there is no annotation yet. A course can use it to say how
  to write one (what to pick, which tags). Without it the list says "None yet. Add the first one above.", as before.

### Fixed
- An annotation written while the browser was offline is sent to the notebook when the browser is back online. Before, it stayed on
  the page, never reached the notebook, and was lost on a reload.
- Replay (and stepping) opens the tab that holds the table or map an annotation points at, so that it can be outlined. Before,
  a target in a tab the reader was not on stayed out of sight.

### Changed
- A pinned table cell or column blinks until the reviewer clicks, presses Escape or replays another annotation, like a pinned node or
  link of a map. A whole table or map keeps the short outline.

## 0.6.0

### Fixed
- The PDF export draws the output of a step that returns several variables (`figure, meta = ...`). It used to say that the output
  could not be recovered, because the step does not say which of its variables an annotation is about. When exactly one of them is a
  table or a figure, that one is used; when none or several are, nothing is guessed and the report says so, as before.

### Changed
- The PDF report shows which part of a map an annotation is about. For a Plotly Sankey (such as a Linear Continuous Process Mapper
  map), the pinned node or link is drawn in colour with the rest faded, and its name and number of cases are written on the
  figure. A pin that is not found, or that matches several marks, leaves the figure as it was.
- The report words a pinned link or node plainly (`link into A_Cancelled, 6,840 cases`) instead of the recorded
  `{...} -> {...} (A_Cancelled (6840))`.
- Entries are grouped under a heading per task when they carry `task8`, `task 9`, ... tags. A map drawn for the same step and
  element is drawn once; later entries say "Same as Figure n".
- A small dict of numbers, such as the counts of a summary step, is drawn as a table, not as Python text.
- The summary says "written 06 Nov 2026, 23:25" when the first and the last annotation were written in the same minute.

## 0.5.2

### Changed
- Replay makes a pinned node or link of a map blink until the reviewer moves on. A short pulse was easy to miss on a small mark.
  The mark is filled and outlined in amber, fades in and out, and stops on a click or Escape, when another annotation is replayed,
  or after a minute. Tables, cells and whole artifacts keep the short outline.

## 0.5.1

### Fixed
- Replay finds the pinned cell, node or link of a map that has to be drawn again. Moving the stepper redraws the maps of the
  notebook, which for a large map takes longer than the first look at it, and Replay then stayed on the outline of the whole map.
  It now keeps looking, for a few seconds, until the pinned element is there.

## 0.5.0

### Added
- Replay points at what an annotation pinned, not at the whole artifact. A pinned table cell or column is outlined in the table,
  and a pinned node or link of a Plotly Sankey (such as a Linear Continuous Process Mapper map) is outlined on the map. The picker
  can now pin a Sankey node or link; a node is recorded by its label and a link as `source -> target (label)`.
- A pinned cell is recorded with its value (`row 2, column amount = 30`). On replay the recorded row is used while it still holds
  that value; if the table was sorted, filtered or paged differently, the one row that holds it is used. When the value is in
  several rows, in none, or on another page, the whole table is outlined instead of a wrong cell. A cell recorded by an earlier
  version has no value and is found by its row, as before.
- `frontend/src/locators.ts`: the lookup from a recorded pin back to its element, the counterpart of the detail resolvers.
  Pins it cannot find, and kinds without a locator, keep the outline around the whole artifact.

## 0.4.6

### Changed
- The player stays in view while you read the annotations: the sidebar no longer scrolls as a whole, only the annotation list does.
- A closed annotation reads "Step 3: first 30 characters…" (the step number is the one the player shows) so the list is an even
  column; clicking it opens the whole note, tags and artifacts, and clicking again folds it shut.

## 0.4.5

### Fixed
- The tags of a note belong to that note. pmprov keeps tags per step, so every note on a step showed the tags of all the notes
  on it (an intent and its findings, written on the same map, all showed `#intent #finding`). The adapter now keeps each note's
  own tags in `note_tags.json` next to `provenance.db`, shows them on that note alone, and keeps pmprov's tags of the step as
  their union. A note saved by an earlier version has no record and shows its step's tags, as before.

## 0.4.4

### Added
- Stepping through a recorded analysis flashes what the step produced. When a reviewer moves the stepper (not only when they press
  Replay on a note), the tables and maps the notebook shows under that step's own state id are scrolled into view and outlined, so
  it is easy to see where a step shows up. `Snapshot.produced_here(name)` says whether the step the snapshot ends at (re)bound a
  name; a notebook gives such an output the snapshot's `state_id` as its `artifact_id`, and an earlier output a different one.

## 0.4.3

### Added
- `Sync` knows when a course is closed: a save the server refuses because the course's closing time has passed gives the status
  `closed` ("This course is closed, so your work is no longer saved. What you saved before is kept.") and is not retried. Restoring
  still works, so a closed course can be read.

## 0.4.2

### Changed
- `Sync` saves sooner: a change is sent 2 seconds after the last one (it was 5), checked every second. While a change is waiting
  its status is `pending` ("Saving your latest changes… please wait a moment before closing this page."), so a student can
  tell when it is safe to close the page; it returns to `saved` once the change is on the server, or when it turned out not
  to change anything.
- `zip_provenance` leaves out stored values over 500 KB (it was 2 MB). Maps and tables are a few KB to a few tens of KB; what
  the limit removes are copies of a whole event log, which made the zip several MB for no benefit. Pass `max_artifact_bytes`
  to change it.
- `zip_provenance` makes the same zip for the same contents: the files' modification times are no longer written into it. A
  file that was only touched used to change the zip, and `Sync` saved an identical copy again.

## 0.4.1

### Fixed
- `Sync` could not save while pmprov had `provenance.db` open on Windows (the zip raised `PermissionError`), and the failure
  ended the background saver for good. It now reads the folder while holding pmprov's connection lock, so no connection has the
  file open and the copy is consistent, and a failed attempt is reported as status `busy` and tried again. The saver no longer
  stops on any one failure.

## 0.4.0

### Added
- `provenance_widget.sync.Sync`: keeps a provenance folder on a `provenance-sync` server under the student's key. `restore()`
  brings the stored work back into an empty (or older) folder when a notebook opens, `push()` saves a changed folder, and
  `start()` saves in the background a few seconds after the last change. It never raises into the notebook: what goes wrong
  (wrong key, no connection, a copy saved from another tab) becomes `status`, in words a student can act on. Another
  student's local copy is never uploaded under a key, and work that was never synced is put aside, not overwritten. The key
  is held in memory and is not written into the provenance folder.
- `PmprovAdapter.repeated_runs(min_length=4)`: sequences of steps that were run again (the same functions with the same
  arguments, one after another), and `describe_run()` for a sentence about each. Nothing is filtered or removed: it only says
  where to look, and a single step run twice is not flagged.

## 0.3.1

### Fixed
- Picking a very large Plotly Sankey (more than 1,500 nodes, such as a sequence-based process map of a whole log) no longer
  blocks the notebook for many seconds: the picture of it is not rendered for the annotation, and the exported report draws
  it from the recorded step instead.

## 0.3.0

### Added
- Pressing Replay on a note in the reviewer now points at what the note is about: the notebook scrolls to the
  targeted table or chart (found by the name it was picked under) and an outline flashes around it. It needs the
  notebook to show that element with `show_table`, `show_chart` or `show`.

### Fixed
- The stepper said "Viewing an earlier step. Notebook outputs still show the latest run." on every earlier step. It now
  says so only when the notebook's cells do not follow the replay cursor (`panel.reactive_cursor`).

### Removed
- The `↺ @tag` button on a note, its "Restoring parameters to ..." banner, `ProvenancePanel.request_restore()`,
  `acknowledge_restore()` and the `restore_request` / `restore_ack` traits. Nothing consumed the request: no parameter was
  restored and the banner never went away. The button did what Replay does, so Replay is the way to jump to a note's step.

## 0.2.5

### Fixed
- A note keeps what it was written about. The element an analyst picked (which map or table, the clicked part) was
  held only by the sidebar, and a reloaded note, such as in the reviewer, fell back to "step id - Whole dataset".
  It is now saved in `picked_elements.json` next to `provenance.db` (so it travels with the folder, and without the
  snapshot of the value) and read back with the note. Deleting a note removes its entry.

### Added
- `provenance_widget.portable`: `zip_provenance(folder)` zips a history without the stored values that are too big to
  carry (over 2 MB each, and the largest ones when the artifacts pass 25 MB in total) and says what it left out;
  `unpack_provenance(zip_bytes, folder)` unzips it refusing paths outside the folder; `relocate_artifacts(db, dir)`
  repoints the stored paths. A step whose value was left out still shows in the history, it just cannot restore it.
- Apache License 2.0 (`LICENSE`, and `license` in the package metadata).
- `guides/portable-provenance.md`: moving a stored history to another machine (for example from molab to a laptop), why the
  stored artifact paths break the restore of maps and tables, and the short fix.

## 0.2.4

### Fixed
- The exported PDF draws what the analyst picked. A target now carries a snapshot of the element it was picked on,
  and the report draws that snapshot instead of looking a variable up at the recorded step, which returned an
  unrelated table for tables built inside a display cell.
- "Export PDF" with a live source no longer waits for the source's storage queue. It builds the report from what
  the sidebar holds, on its own thread, so it finishes in seconds while a long history is still being written.
- The target of a picked table cell or column names the column ("column Attribute") instead of running the column's
  name into its type and distinct count.

### Added
- `show(element, artifact_id, artifact_name, value=...)` makes any element pickable. Snapshots have a `kind`:
  a table (its head, as shown), text, or an image (matplotlib, Altair, Plotly and PIL figures). `show_chart` takes
  the underlying `figure` so a picked chart is drawn as an image.
- `export_pdf(include_authors=False, include_settings=False)`: the report no longer lists the author or the
  step's settings unless asked to, and prints only short scalar settings of the step itself.

### Changed
- Step labels in the report read as words and are cut at the first bracket or parenthesis and at 40 characters
  (a chained call used to print whole).

## 0.2.3

### Fixed
- A long analysis history no longer slows the notebook down. The panel's background refresh re-read every
  recorded state from the database every 0.75 s (one connection each), which kept a core busy once a history held a
  few hundred states and starved the notebook. A recorded state never changes, so `PmprovAdapter` now builds each
  node once and reloads only the annotations of states they changed on, and the panel pushes the tree to the browser
  only when it changed.
- With a live source, the first tree is built by the refresh thread instead of while the panel is constructed, so
  opening a notebook on a large history no longer waits for it.
- "Export PDF" with a live source runs on the same background worker as annotation writes, after the writes already
  queued, instead of on marimo's kernel thread, where it froze every other UI element while pmprov's storage queue drained.

## 0.2.2

### Fixed
- Saving, editing or removing an annotation in the sidebar no longer freezes the notebook. With a live pmprov
  history the save waited, on marimo's kernel thread, for pmprov's storage queue (which can hold minutes of
  artifact writes), so every other UI element (dropdowns, sliders, the PDF export) stopped responding until it
  drained. These writes now run, in order, on a background worker for live sources. Fixed sources are unchanged.

### Added
- `ProvenancePanel.wait_for_persistence(timeout=None)` blocks until the queued annotation writes have reached the
  source, for scripts and tests.

## 0.2.1

### Fixed
- A note typed in the sidebar before the first analysis step was recorded (or while the sidebar's tree was
  still empty) carried the "composer" placeholder and was silently dropped, so it vanished after a restart.
  It now attaches to the latest state the source has recorded, and is kept and saved as soon as the first step
  appears.
- Failures to save, edit or remove an annotation are logged as warnings instead of being swallowed.

## 0.2.0

### Added
- Reviewer replay: step through recorded states (first, back, next, latest) with a
  debugger-like stepper, branch choice and redo memory. Each state re-renders the
  whole notebook as its immutable pmprov snapshot (view only).
- Replay button on every annotation.
- Edit and delete annotations, with timestamps ordered by time.
- Annotations can target the whole analysis (the latest state) by clearing the target.
- `ProvenancePanel(mode=...)` fixes the persona when the panel is created.
- `show_tree` option (construction time, off by default) to show the Tree tab.
- `panel.snapshot(state_id)` and `panel.reactive_cursor(mo.state)` for notebooks that
  render a replayed state.
- `python -m provenance_widget.marimo_launcher run|edit notebook.py` to track
  notebooks started with `marimo run` or `marimo edit`.
- `examples/annotate_notebook.py` (filters, two charts, annotations) and a course-operations benchmark in `benchmarks/pm_course/`.
- Export PDF (analyst): the annotation history as a report in Source Sans (bundled, SIL OFL), in time order, with
  tags, step number and each targeted output drawn as the analysis showed it (marimo-style tables,
  matplotlib, Altair and Plotly figures). Also `panel.export_pdf(path)`. Needs the `pdf` extra.
- `pmprov` optional extra (`pmprov>=0.9`, Python 3.13+).

### Changed
- The `student` persona is now `analyst`. `"student"` still works as a deprecated alias.
- Compact annotation list with icon-only actions and a Pick button in the form.
- The Config tab is removed.
- pmprov 0.9.0 is recommended. Older versions replay through a slower fallback.

### Fixed
- The annotation text box no longer clears while typing.
- Deleting or editing an annotation keeps pmprov tags in sync, also after a restart.
