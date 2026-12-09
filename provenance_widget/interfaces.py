from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Protocol


class StepCategory(str, Enum):
    DATA_LOADING = "DATA_LOADING"
    CLEANING = "CLEANING"
    FEATURE_ENGINEERING = "FEATURE_ENGINEERING"
    AGGREGATION = "AGGREGATION"
    COMPARISON = "COMPARISON"
    ANALYSIS = "ANALYSIS"


@dataclass
class Agent:
    agent_id: str
    agent_type: str
    display_name: str
    # the model an AI agent ran on (pmprov 0.11 and later); None for a person and for histories that do not record it
    model: str | None = None


AI_AGENT_TYPE = "ai"


def is_agent_note(annotation: Any) -> bool:
    """Whether an annotation was written by an AI agent. The one place that decides it: the Annotations tab, its count and
    order, and the exported report leave such annotations out until the analyst has confirmed them (see `is_listed_note`; the
    frontend's `isAgentNote` applies the same rule to the same field).

    Takes an `Annotation` or its serialized dict (`author.agent_type`); anything without an author counts as human.
    """
    author = annotation.get("author") if isinstance(annotation, dict) else getattr(annotation, "author", None)
    agent_type = author.get("agent_type") if isinstance(author, dict) else getattr(author, "agent_type", None)
    return agent_type == AI_AGENT_TYPE


def confirmation_of(annotation: Any) -> dict | None:
    """Who confirmed an agent's annotation and when (`{"by", "time"}`), or None while it is only a suggestion."""
    confirmed = annotation.get("confirmed") if isinstance(annotation, dict) else getattr(annotation, "confirmed", None)
    return confirmed if isinstance(confirmed, dict) and confirmed.get("by") else None


def is_listed_note(annotation: Any) -> bool:
    """Whether an annotation belongs in the Annotations tab and the report: the analyst's own, and an agent's once confirmed."""
    return not is_agent_note(annotation) or confirmation_of(annotation) is not None


@dataclass
class ColumnAdded:
    name: str
    dtype: str


@dataclass
class ColumnRemoved:
    name: str
    dtype: str


@dataclass
class Delta:
    columns_added: list[ColumnAdded]
    columns_removed: list[ColumnRemoved]
    row_count_before: int
    row_count_after: int

    def summary(self) -> str:
        parts = []
        for c in self.columns_added:
            parts.append(f"+{c.name}")
        for c in self.columns_removed:
            parts.append(f"-{c.name}")
        parts.append(f"rows {self.row_count_before}->{self.row_count_after}")
        return ", ".join(parts)


@dataclass
class Operation:
    operation_id: str
    name: str
    operation_type: str
    command_name: str
    category: StepCategory


@dataclass
class ArtifactRef:
    artifact_id: str
    artifact_name: str
    granularity: str
    detail: str | None = None
    # What the picked element showed (a table's head, a text), kept so the report can draw it again after a reload. None for a
    # reference that carries none; a picture is not kept.
    snapshot: dict | None = None


@dataclass
class Tag:
    name: str
    color: str


@dataclass
class Annotation:
    annotation_id: str
    title: str
    note: str
    tags: list[Tag]
    artifacts: list[ArtifactRef]
    author: Agent
    timestamp: str
    # set once the analyst changed the text in the panel (pmprov itself does not keep that); shown on an agent's annotation
    edited_by_analyst: bool = False
    # set once the analyst confirmed an agent's annotation ({"by": the analyst, "time"}); until then it is only a suggestion
    confirmed: dict | None = None


@dataclass
class ProvenanceNode:
    state_id: str
    parent_state_id: str | None
    branch_id: str
    operation: Operation
    params: dict
    delta: Delta
    annotations: list[Annotation] = field(default_factory=list)
    # who made the step (None when the source does not say); a step of an AI agent gets a badge in the panel
    agent: Agent | None = None


@dataclass
class ProvenanceTree:
    nodes: dict[str, ProvenanceNode]
    root_id: str
    branches: dict[str, str]

    def children_of(self, state_id: str) -> list[ProvenanceNode]:
        return [n for n in self.nodes.values() if n.parent_state_id == state_id]


class ProvenanceSource(Protocol):
    def get_tree(self) -> ProvenanceTree: ...

    def state_for_artifact(self, artifact_id: str) -> str | None:
        """Return the state_id of the analysis state that contains/produced
        this artifact, or None if the source can't resolve it.

        Used to associate a new annotation with the right tree node purely
        from the artifact it targets, without the caller having to thread a
        state_id through by hand.
        """
        ...

    # Optional: implement to make committed annotations durable instead of
    # ephemeral widget-trait state. Not part of the Protocol's required
    # surface — ProvenancePanel checks for it with hasattr() (see widget.py)
    # so sources without persistence (MockProvenanceSource, EmptyProvenanceSource)
    # don't need a no-op implementation.
    #
    # def persist_annotation(self, state_id: str, annotation_dict: dict) -> str | None: ...
    # def remove_annotation(self, annotation_id: str) -> None: ...
    # def update_annotation(self, annotation_id: str, annotation_dict: dict) -> None: ...


class ChatProvider(Protocol):
    """What ``ProvenancePanel(chat=...)`` plugs in: the other end of the chat drawer. Duck-typed; nothing here knows what is behind it.

    The panel calls these (on the kernel's thread, so they should return quickly; run long work in a thread of your own):
    ``attach(panel)`` once, at the end of the panel's construction; ``send(text)`` when the analyst sends a message;
    ``stop()``; ``set_model(name)``; ``set_unlocked(cell_ids)`` when the analyst changes the cells opened to the agent (answer with
    ``panel.chat_set_unlocked(accepted_ids)``); ``note_changed(annotation_id, text)`` after the analyst edited an agent's annotation in
    the chat (``text`` is the new text) or deleted it (``text`` is None), so the stored conversation can follow.

    Optionally ``note_confirmed(annotation_id)`` after the analyst confirmed an agent's annotation (an agent's annotation is only a suggestion
    until then; the chat item gets ``confirmed: True``, and the source's optional ``confirm_annotation(annotation_id)`` keeps the confirmation).

    Optionally ``keep_edit(cell_id)`` and ``undo_edit(cell_id, reason="")`` (the analyst's optional reason, at most 500 characters; a
    provider whose ``undo_edit`` takes the cell only is called with the cell only), when the analyst presses Keep or Undo on the banner of a cell the agent
    changed (a provider without them is simply not asked). The provider tells the panel which edits are pending with
    ``panel.chat_set_cell_edits([{"cell_id", "kind": "edited" | "added", "before", "after"}])``; the page marks those cells.

    Table changes (a filtered view, a chart tab the agent added) have no cell to carry a banner, and app mode has no cell editors at all, so
    they are listed in the drawer, in a strip above the composer, in both modes: ``panel.chat_set_table_edits([{"id": "table:<change>",
    "kind": str, "label": str}])`` (at most 50 entries, labels at most 200 characters). Keep and Undo there call the same ``keep_edit(id)``
    and ``undo_edit(id, reason="")`` with the entry's ``id``, so a provider tells table ids (``"table:..."``) from cell ids itself.

    Optionally, for the analyst's framing of a conversation (a provider without them is simply not asked; the reviewer cannot use them):
    ``set_framing(context)`` (the text of the Context field, sent when she stops typing), ``add_context_file(name, data)`` (``data`` is the
    file's bytes; only ``.txt``, ``.md``, ``.markdown`` and ``.pdf`` of at most 10 MB reach it, the panel having checked name and size),
    ``remove_context_file(name)`` and ``new_conversation()`` (not called while the agent works). The provider answers with
    ``panel.chat_set_framing({"context", "files": [{"name", "kind", "size", "sha256", "text_chars", "pages"?}]})``,
    which the page shows; a file counts as added once the framing lists it.

    Optionally, for the plan before acting (the same rules): ``set_plan_first(on)`` when the analyst flips the "Plan first" switch (the provider
    reports the switch in ``chat_config(..., plan_first=...)``; without that argument the switch is not offered), and
    ``approve_plan(item_id)`` when she presses Go on a ``plan`` item.

    The provider reports through these panel methods, which may be called from any thread:
    ``chat_set_items(items)``, ``chat_add(item)`` (a finished item; the same id replaces it), ``chat_live(item_id, text)`` (the
    message being written), ``chat_status(status, note="")``, ``chat_config(models, model, lock_ui, cells, notice, plan_first=None)``,
    ``chat_set_unlocked(cell_ids)``, ``chat_set_framing(framing)`` and ``chat_set_table_edits(edits)``.

    An item is ``{"id", "role", "text", "time"}`` with ``role`` one of ``user``, ``agent``, ``tool``, ``notice``, ``note`` (an annotation of the agent; ``confirmed: True`` once the analyst confirmed it, until then it is shown as a suggestion), ``summary`` (what changed while the analyst was away, computed by the provider without a model: ``text`` is the headline, ``lines`` a list of
    short lines under it, ``since`` the moment it counts from, and ``ask: True`` offers a button that sends "Summarise what changed since <since> and what is
    still open, citing the steps." as a message), ``plan`` (the agent's plan, shown as a card: it also has
    ``state``, ``open`` until the analyst answers it, then ``approved`` or ``replaced``; Go and Change are offered while it is open), and
    optionally ``tool`` (the tool's name), ``allowed`` (False: the call was denied), ``ok`` (False: the call failed), ``detail``,
    ``annotation_id`` (a ``note`` item: the annotation the agent wrote), ``cell_id`` and ``turn``. For a ``tool`` item ``text`` is one
    short human line ("Read cell 14") and ``detail`` the raw call and result, shown only when a step is opened; the tool items of one
    ``turn`` (an integer the provider raises with every analyst message) fold into one line in the drawer, which counts the denied and
    failed ones, and clicking a step with a ``cell_id`` scrolls that cell into view. For a ``note`` item (shown as an annotation) ``detail`` is a short mark such
    as "edited by the analyst"; for an ``agent`` item ``detail == "interrupted"`` shows a small "stopped" tag. Agent text is read as
    light Markdown (bold, italic, code, fenced code, lists, headings) and shown as elements, never as markup.
    ``status`` is one of ``idle``, ``starting``, ``working``, ``stopping``, ``error``. ``lock_ui`` is ``cells``, ``all_locked`` or ``off``.
    """

    def attach(self, panel) -> None: ...

    def send(self, text: str) -> None: ...

    def stop(self) -> None: ...

    def set_model(self, name: str) -> None: ...

    def set_unlocked(self, cell_ids: list[str]) -> None: ...

    def note_changed(self, annotation_id: str, text: str | None) -> None: ...


class TableControl(Protocol):
    """What ``ProvenancePanel.table_request`` offers a provider (a chat's agent, say): driving the page's ``mo.ui.table`` the way the
    analyst does, through marimo's own frontend, and reading what results. Implemented by the panel; a provider only calls it.

    Needs a marimo whose frontend has the table control patch (``window.__marimoTableControl.version == 1``); a stock marimo, or no
    page open, answers ``no answer``. A table is named by the ``mo.ui.table``'s UI element object id (``emfo-0``).

    ``panel.table_request(kind, detail, timeout=30.0, actor=None) -> concurrent.futures.Future`` returns at once, from any thread (never
    wait on the future in the kernel's thread: the reply is delivered by it). ``timeout`` (seconds, 1 to 120) bounds marimo's reply.
    The detail by ``kind``:

    - ``"view"``: ``{table, query?, sort?: [{by, descending}], filters?: [{id, value}], openChartBuilder?}`` sets the table's search,
      sort and column filters (what is not given is left as it is; ``[]`` / ``""`` clears).
    - ``"chart_tabs"``: ``{table, mode?: "append" | "replace" | "remove", select?, tabs: [{tabName?, chartType, config}]}`` adds, replaces
      or removes Visualize chart tabs (to remove: ``[{tabName}]``). ``config`` is marimo's own chart config.
    - ``"state"``: ``{table?}`` reads the view and tabs of one table, or of all (``tables``).

    The future's result is always a dict, never an exception: the reply ``{"ok": True, "table", "view": {query, sort, filters,
    chartBuilderOpen}, "previous": {...same, before the change}, "tabs": [{tabName, chartType, config}], "previousTabs"?}`` (``state``
    without a table: ``{"ok": True, "tables": [{table, cellId, view, tabs}]}``), or ``{"ok": False, "error": ...}`` with marimo's reason,
    ``"unavailable"`` (a page said it has no patched marimo: nothing was done), ``"no answer"`` (no page took the request within 5 s:
    none is open, or the kernel was too busy to deliver the answer, so a page may have applied it), ``"timeout"`` (a page took the
    request and marimo's reply did not come: same, the outcome is unknown; ask for the table's ``state`` to find out) or ``"invalid
    request: ..."`` (nothing was sent). A chart request that ended as ``no answer`` or ``timeout`` and whose reply still arrives within a
    few minutes is still claimed for its ``actor``. What comes back from the page is bounded and typed
    (see ``table_control.clean_reply``). With several pages open every page applies the request and the first reply decides.

    A ``chart_tabs`` request with ``mode: "remove"`` that succeeds makes the panel call the source's optional ``forget_chart_tabs(tab_names,
    tables=None, cell=None)`` (``PmprovAdapter`` records a ``remove_chart_tabs`` step), so that the removed tabs are not restored again,
    in this session or after a restart.

    ``actor`` (opaque) is for a ``chart_tabs`` request: when it succeeds, the chart capture that the page sends once the new tab has
    settled (within 90 s, for the tabs the request added, unchanged) is recorded as a step of the actor instead of the analyst's, through
    the source's ``record_chart(..., agent=actor)`` when that takes ``agent`` (``PmprovAdapter`` does: a pmprov ``Agent`` registered in the
    tracker, or its id). A chart the analyst builds otherwise stays hers. The panel records nothing itself for ``view`` requests: the
    caller records those steps.
    """

    def table_request(self, kind: str, detail: dict, timeout: float = 30.0, actor: Any = None): ...


class EmptyProvenanceSource:
    """A ProvenanceSource with nothing recorded yet — no nodes, no artifacts.

    For notebooks that want to show the widget before any real analysis
    history exists (e.g. before a PmprovAdapter-backed session has started).
    """

    def get_tree(self) -> ProvenanceTree:
        return ProvenanceTree(nodes={}, root_id="", branches={})

    def state_for_artifact(self, artifact_id: str) -> str | None:
        return None
