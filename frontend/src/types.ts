export interface Delta {
  columnsAdded: { name: string; dtype: string }[];
  columnsRemoved: { name: string; dtype: string }[];
  rowCountBefore: number;
  rowCountAfter: number;
  summary: string;
}

export interface ArtifactRefJson {
  artifactId: string;
  artifactName: string;
  granularity: string;
  detail: string | null;
  // the head of the picked table as it was shown (see display.show_table), drawn in the exported report
  // kind "table": columns/rows/total_*; "text": text; "image": png (base64). Built by provenance_widget/element_snapshot.py
  snapshot?: { kind?: "table" | "text" | "image"; [field: string]: unknown } | null;
}

export interface TagJson {
  name: string;
  color: string;
}

// Who made a step or wrote an annotation. `agent_type` is "human" or "ai"; `model` is set for an AI agent that recorded one.
export interface AgentJson {
  agent_id: string;
  agent_type: string;
  display_name: string;
  model?: string | null;
}

export interface AnnotationJson {
  annotationId: string;
  title: string;
  note: string;
  tags: TagJson[];
  artifacts: ArtifactRefJson[];
  author: AgentJson;
  timestamp: string;
  // the analyst changed an agent's annotation in the panel; it keeps its agent
  editedByAnalyst?: boolean;
  // set once the analyst confirmed an agent's annotation; until then it is only a suggestion
  confirmed?: { by: string; time: string } | null;
}

export interface OperationJson {
  operationId: string;
  name: string;
  operationType: string;
  commandName: string;
  category: string;
}

export interface ProvenanceNodeJson {
  stateId: string;
  parentStateId: string | null;
  branchId: string;
  operation: OperationJson;
  params: Record<string, unknown>;
  delta: Delta;
  annotations: AnnotationJson[];
  agent?: AgentJson | null;
}

export interface ProvenanceTreeJson {
  rootId: string;
  branches: Record<string, string>;
  nodes: Record<string, ProvenanceNodeJson>;
}

export const CATEGORY_COLOR: Record<string, string> = {
  CLEANING: "#0EA5E9",
  FEATURE_ENGINEERING: "#10B981",
  ANALYSIS: "#F59E0B",
  COMPARISON: "#F43F5E",
  DATA_LOADING: "#8B5CF6",
  AGGREGATION: "#8B5CF6",
};
