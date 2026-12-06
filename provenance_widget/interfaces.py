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
    order, and the exported report leave such notes out (the frontend's `isAgentNote` applies the same rule to the same field).

    Takes an `Annotation` or its serialized dict (`author.agent_type`); anything without an author counts as human.
    """
    author = annotation.get("author") if isinstance(annotation, dict) else getattr(annotation, "author", None)
    agent_type = author.get("agent_type") if isinstance(author, dict) else getattr(author, "agent_type", None)
    return agent_type == AI_AGENT_TYPE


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
    # set once the analyst changed the text in the panel (pmprov itself does not keep that); shown on an agent's note
    edited_by_analyst: bool = False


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


class EmptyProvenanceSource:
    """A ProvenanceSource with nothing recorded yet — no nodes, no artifacts.

    For notebooks that want to show the widget before any real analysis
    history exists (e.g. before a PmprovAdapter-backed session has started).
    """

    def get_tree(self) -> ProvenanceTree:
        return ProvenanceTree(nodes={}, root_id="", branches={})

    def state_for_artifact(self, artifact_id: str) -> str | None:
        return None
