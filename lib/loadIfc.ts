import type { ElementData, EntityRef, GeomPart, IfcModelData, PrimValue } from "./types";

// web-ifc value objects wrap primitives as { type, value }; references are type 5.
const REF_TYPE = 5;

function toPrim(v: unknown): PrimValue | undefined {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") return quantize(v);
  if (Array.isArray(v)) return undefined;
  if (typeof v === "object") {
    const o = v as { type?: number; value?: unknown };
    if (o.type === REF_TYPE) return undefined;
    if ("value" in o) return toPrim(o.value);
  }
  return undefined;
}

/** Round numbers to 6 significant digits so serialization noise (0.0 vs 0.) doesn't diff. */
function quantize(n: number): number {
  if (!Number.isFinite(n)) return n;
  return Number(n.toPrecision(6));
}

const FNV_PRIME = 16777619;

function mix(h: number, v: number): number {
  return Math.imul(h ^ (v | 0), FNV_PRIME);
}

/** Hash one geometry part; vertex coords quantized to 1/1000 of a model unit. */
function hashPart(part: GeomPart): number {
  let h = 0x811c9dc5;
  const { vertices, indices, matrix } = part;
  h = mix(h, vertices.length / 6);
  h = mix(h, indices.length);
  // Positions only (skip normals - derived data).
  for (let i = 0; i < vertices.length; i += 6) {
    h = mix(h, Math.round(vertices[i] * 1000));
    h = mix(h, Math.round(vertices[i + 1] * 1000));
    h = mix(h, Math.round(vertices[i + 2] * 1000));
  }
  for (let i = 0; i < indices.length; i++) h = mix(h, indices[i]);
  for (let i = 0; i < 12; i++) h = mix(h, Math.round(matrix[i] * 1e6)); // rotation/scale
  for (let i = 12; i < 15; i++) h = mix(h, Math.round(matrix[i] * 1000)); // translation
  return h >>> 0;
}

function hashParts(parts: GeomPart[]): number {
  const hashes = parts.map(hashPart).sort((a, b) => a - b);
  let h = 0x811c9dc5;
  for (const p of hashes) h = mix(h, p);
  return h >>> 0;
}

// Attributes that are meaningless for comparison or compared elsewhere.
const SKIP_ATTRS = new Set(["expressID", "type", "GlobalId", "OwnerHistory"]);

export interface LoadOptions {
  /** Absolute URL prefix for web-ifc wasm files (browser only). */
  wasmPath?: string;
  onProgress?: (message: string) => void;
}

export async function loadIfcModel(
  data: Uint8Array,
  opts: LoadOptions = {},
): Promise<IfcModelData> {
  const WebIFC = await import("web-ifc");
  const api = new WebIFC.IfcAPI();
  if (opts.wasmPath) api.SetWasmPath(opts.wasmPath, true);
  await api.Init();

  const modelID = api.OpenModel(data, {});
  try {
    opts.onProgress?.("reading geometry");
    const geometry = new Map<number, GeomPart[]>();
    api.StreamAllMeshes(modelID, (mesh) => {
      const parts: GeomPart[] = [];
      const placed = mesh.geometries;
      for (let i = 0; i < placed.size(); i++) {
        const pg = placed.get(i);
        const geom = api.GetGeometry(modelID, pg.geometryExpressID);
        const vertices = api
          .GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize())
          .slice();
        const indices = api
          .GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize())
          .slice();
        geom.delete();
        if (vertices.length === 0) continue;
        parts.push({ vertices, indices, matrix: [...pg.flatTransformation] });
      }
      if (parts.length > 0) geometry.set(mesh.expressID, parts);
    });

    opts.onProgress?.("reading property sets");
    const { psetsByElement, readPset } = readPsets(api, WebIFC, modelID);

    opts.onProgress?.("reading relationships");
    const rels = readRelationships(api, WebIFC, modelID);

    // Openings and other feature elements are excluded (like IfcOpenShell's
    // ifcdiff); their effect is visible through the host element's geometry.
    const featureIds = new Set<number>();
    const features = api.GetLineIDsWithType(modelID, WebIFC.IFCFEATUREELEMENT, true);
    for (let i = 0; i < features.size(); i++) featureIds.add(features.get(i));

    opts.onProgress?.("reading elements");
    const elements = new Map<string, ElementData>();
    const productIds = api.GetLineIDsWithType(modelID, WebIFC.IFCPRODUCT, true);
    for (let i = 0; i < productIds.size(); i++) {
      const expressID = productIds.get(i);
      if (featureIds.has(expressID)) continue;
      const line = api.GetLine(modelID, expressID);
      if (!line?.GlobalId?.value) continue;
      const globalId: string = line.GlobalId.value;

      const attrs: Record<string, PrimValue> = {};
      for (const key of Object.keys(line)) {
        if (SKIP_ATTRS.has(key)) continue;
        const prim = toPrim(line[key]);
        if (prim !== undefined) attrs[key] = prim;
      }

      // Effective psets: type psets first, instance psets of the same name override.
      const typeEntry = rels.typeByElement.get(expressID);
      let psets = psetsByElement.get(expressID) ?? {};
      if (typeEntry) {
        const typePsets: Record<string, Record<string, PrimValue>> = {};
        const typeLine = api.GetLine(modelID, typeEntry.typeExpressID);
        if (Array.isArray(typeLine?.HasPropertySets)) {
          for (const handle of typeLine.HasPropertySets) {
            if (!handle?.value) continue;
            const pset = readPset(handle.value);
            if (pset) typePsets[pset.name] = pset.props;
          }
        }
        psets = { ...typePsets, ...psets };
      }

      // Materials and classifications fall back to the type's association.
      const inherit = (map: Map<number, string[]>) =>
        map.get(expressID) ??
        (typeEntry ? map.get(typeEntry.typeExpressID) : undefined) ??
        [];

      const parts = geometry.get(expressID);
      elements.set(globalId, {
        expressID,
        globalId,
        ifcType: api.GetNameFromTypeCode(line.type),
        name: line.Name?.value ?? "",
        attrs,
        psets,
        typeRef: typeEntry?.ref ?? null,
        container: rels.containerByElement.get(expressID) ?? null,
        aggregate: rels.aggregateByElement.get(expressID) ?? null,
        classifications: inherit(rels.classificationsByElement),
        materials: inherit(rels.materialsByElement),
        geomHash: parts ? hashParts(parts) : 0,
        hasGeometry: !!parts,
      });
    }

    return { elements, geometry };
  } finally {
    api.CloseModel(modelID);
  }
}

type WebIfcModule = typeof import("web-ifc");
type IfcAPI = InstanceType<WebIfcModule["IfcAPI"]>;

interface PsetReadResult {
  psetsByElement: Map<number, Record<string, Record<string, PrimValue>>>;
  /** Reads a single IfcPropertySet/IfcElementQuantity by expressID (cached). */
  readPset: (psetID: number) => { name: string; props: Record<string, PrimValue> } | null;
}

/** Single pass over IfcRelDefinesByProperties: expressID -> pset name -> prop -> value. */
function readPsets(api: IfcAPI, WebIFC: WebIfcModule, modelID: number): PsetReadResult {
  const result = new Map<number, Record<string, Record<string, PrimValue>>>();
  const psetCache = new Map<number, { name: string; props: Record<string, PrimValue> } | null>();

  const readPset = (psetID: number) => {
    let cached = psetCache.get(psetID);
    if (cached !== undefined) return cached;
    cached = null;
    const pset = api.GetLine(modelID, psetID);
    const propHandles = pset?.HasProperties ?? pset?.Quantities;
    if (pset?.Name?.value && Array.isArray(propHandles)) {
      const props: Record<string, PrimValue> = {};
      for (const handle of propHandles) {
        if (!handle?.value) continue;
        const prop = api.GetLine(modelID, handle.value);
        const propName = prop?.Name?.value;
        if (!propName) continue;
        // IfcPropertySingleValue has NominalValue; quantities have LengthValue,
        // AreaValue, etc. - pick the first *Value attribute that is a primitive.
        for (const key of Object.keys(prop)) {
          if (!key.endsWith("Value")) continue;
          const prim = toPrim(prop[key]);
          if (prim !== undefined && prim !== null) {
            props[propName] = prim;
            break;
          }
        }
      }
      cached = { name: pset.Name.value, props };
    }
    psetCache.set(psetID, cached);
    return cached;
  };

  const relIds = api.GetLineIDsWithType(modelID, WebIFC.IFCRELDEFINESBYPROPERTIES);
  for (let i = 0; i < relIds.size(); i++) {
    const rel = api.GetLine(modelID, relIds.get(i));
    const psetID = rel?.RelatingPropertyDefinition?.value;
    if (!psetID || !Array.isArray(rel.RelatedObjects)) continue;
    const pset = readPset(psetID);
    if (!pset) continue;
    for (const obj of rel.RelatedObjects) {
      if (!obj?.value) continue;
      let byName = result.get(obj.value);
      if (!byName) result.set(obj.value, (byName = {}));
      byName[pset.name] = pset.props;
    }
  }
  return { psetsByElement: result, readPset };
}

interface RelData {
  typeByElement: Map<number, { ref: EntityRef; typeExpressID: number }>;
  containerByElement: Map<number, EntityRef>;
  aggregateByElement: Map<number, EntityRef>;
  classificationsByElement: Map<number, string[]>;
  materialsByElement: Map<number, string[]>;
}

/**
 * Harvest the objectified relationships ifcdiff also inspects: type assignment,
 * spatial containment, aggregation, classification and material associations.
 */
function readRelationships(api: IfcAPI, WebIFC: WebIfcModule, modelID: number): RelData {
  const rels: RelData = {
    typeByElement: new Map(),
    containerByElement: new Map(),
    aggregateByElement: new Map(),
    classificationsByElement: new Map(),
    materialsByElement: new Map(),
  };

  const entityRef = (id: number): EntityRef | null => {
    const line = api.GetLine(modelID, id);
    if (!line) return null;
    const type = api.GetNameFromTypeCode(line.type);
    const name = line.Name?.value;
    const label = name ? `${type} "${name}"` : type;
    return { id: line.GlobalId?.value ?? label, label };
  };

  const eachRel = (
    relType: number,
    relatedKey: string,
    cb: (rel: Record<string, any>, targets: number[]) => void,
  ) => {
    const ids = api.GetLineIDsWithType(modelID, relType);
    for (let i = 0; i < ids.size(); i++) {
      const rel = api.GetLine(modelID, ids.get(i));
      const related = rel?.[relatedKey];
      if (!Array.isArray(related)) continue;
      const targets: number[] = [];
      for (const h of related) if (h?.value) targets.push(h.value);
      if (targets.length > 0) cb(rel, targets);
    }
  };

  eachRel(WebIFC.IFCRELDEFINESBYTYPE, "RelatedObjects", (rel, targets) => {
    const typeID = rel.RelatingType?.value;
    const ref = typeID && entityRef(typeID);
    if (!ref) return;
    for (const t of targets) rels.typeByElement.set(t, { ref, typeExpressID: typeID });
  });

  eachRel(WebIFC.IFCRELCONTAINEDINSPATIALSTRUCTURE, "RelatedElements", (rel, targets) => {
    const ref = rel.RelatingStructure?.value && entityRef(rel.RelatingStructure.value);
    if (!ref) return;
    for (const t of targets) rels.containerByElement.set(t, ref);
  });

  eachRel(WebIFC.IFCRELAGGREGATES, "RelatedObjects", (rel, targets) => {
    const ref = rel.RelatingObject?.value && entityRef(rel.RelatingObject.value);
    if (!ref) return;
    for (const t of targets) rels.aggregateByElement.set(t, ref);
  });

  eachRel(WebIFC.IFCRELASSOCIATESCLASSIFICATION, "RelatedObjects", (rel, targets) => {
    const desc =
      rel.RelatingClassification?.value &&
      describeClassification(api, modelID, rel.RelatingClassification.value);
    if (!desc) return;
    for (const t of targets) {
      const list = rels.classificationsByElement.get(t) ?? [];
      list.push(desc);
      rels.classificationsByElement.set(t, list);
    }
  });

  eachRel(WebIFC.IFCRELASSOCIATESMATERIAL, "RelatedObjects", (rel, targets) => {
    if (!rel.RelatingMaterial?.value) return;
    const descs: string[] = [];
    collectMaterials(api, modelID, rel.RelatingMaterial.value, descs, 0);
    if (descs.length === 0) return;
    for (const t of targets) {
      const list = rels.materialsByElement.get(t) ?? [];
      list.push(...descs);
      rels.materialsByElement.set(t, list);
    }
  });

  return rels;
}

/** "System Identification Name" for an IfcClassificationReference (or IfcClassification). */
function describeClassification(api: IfcAPI, modelID: number, id: number): string | null {
  const line = api.GetLine(modelID, id);
  if (!line) return null;
  // Identification is IFC4; ItemReference is the IFC2x3 name of the same attribute.
  const identification = line.Identification?.value ?? line.ItemReference?.value;
  const name = line.Name?.value;
  let system: string | undefined;
  const sourceID = line.ReferencedSource?.value;
  if (sourceID) {
    const source = api.GetLine(modelID, sourceID);
    system = source?.Name?.value;
  }
  const text = [system, identification, name].filter(Boolean).join(" ");
  return text || null;
}

/**
 * Flatten any IfcMaterialSelect (material, list, layer/profile/constituent sets
 * and their usages) into readable strings, preserving layer order.
 */
function collectMaterials(
  api: IfcAPI,
  modelID: number,
  id: number,
  out: string[],
  depth: number,
) {
  if (depth > 5) return;
  const line = api.GetLine(modelID, id);
  if (!line) return;
  const type = api.GetNameFromTypeCode(line.type).toUpperCase();

  if (type === "IFCMATERIAL") {
    out.push(line.Name?.value ?? "(unnamed material)");
    return;
  }
  if (type === "IFCMATERIALLAYER" || type === "IFCMATERIALPROFILE" || type === "IFCMATERIALCONSTITUENT") {
    const sub: string[] = [];
    if (line.Material?.value) collectMaterials(api, modelID, line.Material.value, sub, depth + 1);
    const name = sub[0] ?? line.Name?.value ?? "(unnamed material)";
    const thickness = toPrim(line.LayerThickness);
    out.push(typeof thickness === "number" ? `${name} (${thickness})` : name);
    return;
  }
  for (const key of ["ForLayerSet", "ForProfileSet"]) {
    if (line[key]?.value) collectMaterials(api, modelID, line[key].value, out, depth + 1);
  }
  for (const key of ["Materials", "MaterialLayers", "MaterialProfiles", "MaterialConstituents", "Constituents"]) {
    if (!Array.isArray(line[key])) continue;
    for (const h of line[key]) {
      if (h?.value) collectMaterials(api, modelID, h.value, out, depth + 1);
    }
  }
}
