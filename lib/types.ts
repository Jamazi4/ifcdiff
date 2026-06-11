export type DiffStatus = "added" | "removed" | "modified";

export type PrimValue = string | number | boolean | null;

/** One placed geometry chunk of an element, raw from web-ifc. */
export interface GeomPart {
  /** Interleaved px py pz nx ny nz, in local coordinates. */
  vertices: Float32Array;
  indices: Uint32Array;
  /** Column-major 4x4 placement matrix. */
  matrix: number[];
}

/** Reference to a related rooted entity, compared by id, displayed by label. */
export interface EntityRef {
  /** GlobalId of the related entity (falls back to the label if not rooted). */
  id: string;
  /** Human-readable, e.g. `IfcBuildingStorey "Level 1"`. */
  label: string;
}

export interface ElementData {
  expressID: number;
  globalId: string;
  ifcType: string;
  name: string;
  /** Direct primitive STEP attributes (Name, Tag, PredefinedType, ...). */
  attrs: Record<string, PrimValue>;
  /** Property/quantity sets: pset name -> prop name -> value (type psets inherited). */
  psets: Record<string, Record<string, PrimValue>>;
  /** Assigned type object (IfcRelDefinesByType). */
  typeRef: EntityRef | null;
  /** Spatial container (IfcRelContainedInSpatialStructure). */
  container: EntityRef | null;
  /** Aggregate parent (IfcRelAggregates). */
  aggregate: EntityRef | null;
  /** Classification references, e.g. "Uniclass EF_25_10 Walls". */
  classifications: string[];
  /** Material descriptions in association order (layers keep their order). */
  materials: string[];
  geomHash: number;
  hasGeometry: boolean;
}

export interface IfcModelData {
  /** Keyed by GlobalId. */
  elements: Map<string, ElementData>;
  /** Keyed by expressID. */
  geometry: Map<number, GeomPart[]>;
}

export interface DiffItem {
  globalId: string;
  status: DiffStatus;
  ifcType: string;
  name: string;
  /** Human-readable change descriptions (modified items only). */
  changes: string[];
  geometryChanged: boolean;
  hasGeometry: boolean;
}

export interface DiffResult {
  items: DiffItem[];
  unchangedCount: number;
  counts: { added: number; removed: number; modified: number };
}
