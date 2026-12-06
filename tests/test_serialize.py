import json

from provenance_widget.mock_source import MockProvenanceSource
from provenance_widget.serialize import tree_to_json


def test_tree_to_json_is_json_serializable():
    tree = MockProvenanceSource().get_tree()
    payload = tree_to_json(tree)
    json.dumps(payload)  # raises if not serializable


def test_tree_to_json_preserves_node_count_and_root():
    tree = MockProvenanceSource().get_tree()
    payload = tree_to_json(tree)
    assert payload["rootId"] == tree.root_id
    assert len(payload["nodes"]) == len(tree.nodes)


def test_tree_to_json_node_has_flat_operation_category_string():
    tree = MockProvenanceSource().get_tree()
    payload = tree_to_json(tree)
    node = payload["nodes"][tree.root_id]
    assert isinstance(node["operation"]["category"], str)
    assert node["operation"]["category"] == "DATA_LOADING"


def test_tree_to_json_node_includes_annotations_and_artifacts():
    tree = MockProvenanceSource().get_tree()
    payload = tree_to_json(tree)
    node = payload["nodes"]["s1"]
    assert node["annotations"][0]["title"] == "Truncate outliers"
    assert node["annotations"][0]["tags"][0]["name"] == "cleaning"
    assert node["annotations"][0]["artifacts"][0]["granularity"] == "column"


def test_tree_to_json_carries_the_agent_of_a_step_and_of_a_note():
    from dataclasses import replace

    from provenance_widget.interfaces import Agent

    tree = MockProvenanceSource().get_tree()
    ai = Agent(agent_id="ai-1", agent_type="ai", display_name="claude", model="m-1")
    node = tree.nodes["s1"]
    node.agent = ai
    node.annotations[0] = replace(node.annotations[0], author=ai, edited_by_analyst=True)

    payload = tree_to_json(tree)["nodes"]["s1"]

    assert payload["agent"] == {"agent_id": "ai-1", "agent_type": "ai", "display_name": "claude", "model": "m-1"}
    assert payload["annotations"][0]["author"]["model"] == "m-1"
    assert payload["annotations"][0]["editedByAnalyst"] is True
    assert tree_to_json(tree)["nodes"]["s2"]["agent"] is None


def test_is_agent_note_reads_a_note_or_its_serialized_form():
    from provenance_widget.interfaces import Agent, is_agent_note

    tree = MockProvenanceSource().get_tree()
    human = tree.nodes["s1"].annotations[0]
    ai = Agent(agent_id="ai-1", agent_type="ai", display_name="claude")

    assert not is_agent_note(human)
    assert is_agent_note({"author": {"agent_type": "ai"}})
    assert not is_agent_note({"author": {"agent_type": "human"}})
    assert not is_agent_note({"author": {"display_name": "A"}})
    assert not is_agent_note({})
    assert is_agent_note(type(human)(**{**human.__dict__, "author": ai}))


def test_tree_to_json_carries_the_confirmation_of_a_note():
    from dataclasses import replace

    tree = MockProvenanceSource().get_tree()
    assert tree_to_json(tree)["nodes"]["s1"]["annotations"][0]["confirmed"] is None
    tree.nodes["s1"].annotations[0] = replace(tree.nodes["s1"].annotations[0], confirmed={"by": "Ana", "time": "2026-12-06T10:00:00+00:00"})
    assert tree_to_json(tree)["nodes"]["s1"]["annotations"][0]["confirmed"] == {"by": "Ana", "time": "2026-12-06T10:00:00+00:00"}
