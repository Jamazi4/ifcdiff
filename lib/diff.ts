import type { DiffItem, DiffResult, ElementData, EntityRef, IfcModelData, PrimValue } from "./types";

function fmt(v: PrimValue | undefined): string {
  if (v === undefined) return "(none)";
  if (v === null) return "(null)";
  return String(v);
}

function diffRecords(
  a: Record<string, PrimValue>,
  b: Record<string, PrimValue>,
  label: (key: string) => string,
  changes: string[],
) {
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[key] !== b[key]) {
      changes.push(`${label(key)}: ${fmt(a[key])} → ${fmt(b[key])}`);
    }
  }
}

function diffRefs(label: string, a: EntityRef | null, b: EntityRef | null, changes: string[]) {
  if ((a?.id ?? null) !== (b?.id ?? null)) {
    changes.push(`${label}: ${a?.label ?? "(none)"} → ${b?.label ?? "(none)"}`);
  }
}

function diffLists(label: string, a: string[], b: string[], changes: string[]) {
  const as = new Set(a);
  const bs = new Set(b);
  for (const x of a) if (!bs.has(x)) changes.push(`${label} removed: ${x}`);
  for (const x of b) if (!as.has(x)) changes.push(`${label} added: ${x}`);
  // Same entries but different sequence matters for material layers.
  if (as.size === bs.size && a.length === b.length && a.some((x, i) => x !== b[i])) {
    let reordered = true;
    for (const x of a) if (!bs.has(x)) reordered = false;
    if (reordered && a.join("|") !== b.join("|")) changes.push(`${label} order changed`);
  }
}

function compareElements(before: ElementData, after: ElementData): DiffItem | null {
  const changes: string[] = [];

  if (before.ifcType !== after.ifcType) {
    changes.push(`Entity type: ${before.ifcType} → ${after.ifcType}`);
  }
  diffRecords(before.attrs, after.attrs, (k) => k, changes);

  diffRefs("Type", before.typeRef, after.typeRef, changes);
  diffRefs("Container", before.container, after.container, changes);
  diffRefs("Aggregate parent", before.aggregate, after.aggregate, changes);
  diffLists("Classification", before.classifications, after.classifications, changes);
  diffLists("Material", before.materials, after.materials, changes);

  const psetNames = new Set([...Object.keys(before.psets), ...Object.keys(after.psets)]);
  for (const pset of psetNames) {
    const a = before.psets[pset];
    const b = after.psets[pset];
    if (!a) changes.push(`Property set added: ${pset}`);
    else if (!b) changes.push(`Property set removed: ${pset}`);
    else diffRecords(a, b, (k) => `${pset}.${k}`, changes);
  }

  const geometryChanged = before.geomHash !== after.geomHash;
  if (geometryChanged) {
    changes.push(
      before.hasGeometry && !after.hasGeometry
        ? "Geometry removed"
        : !before.hasGeometry && after.hasGeometry
          ? "Geometry added"
          : "Geometry changed",
    );
  }

  if (changes.length === 0) return null;
  return {
    globalId: after.globalId,
    status: "modified",
    ifcType: after.ifcType,
    name: after.name,
    changes,
    geometryChanged,
    hasGeometry: after.hasGeometry || before.hasGeometry,
  };
}

export function computeDiff(before: IfcModelData, after: IfcModelData): DiffResult {
  const items: DiffItem[] = [];
  let unchangedCount = 0;

  for (const [globalId, b] of before.elements) {
    const a = after.elements.get(globalId);
    if (!a) {
      items.push({
        globalId,
        status: "removed",
        ifcType: b.ifcType,
        name: b.name,
        changes: [],
        geometryChanged: false,
        hasGeometry: b.hasGeometry,
      });
    } else {
      const item = compareElements(b, a);
      if (item) items.push(item);
      else unchangedCount++;
    }
  }

  for (const [globalId, a] of after.elements) {
    if (before.elements.has(globalId)) continue;
    items.push({
      globalId,
      status: "added",
      ifcType: a.ifcType,
      name: a.name,
      changes: [],
      geometryChanged: false,
      hasGeometry: a.hasGeometry,
    });
  }

  const order = { removed: 0, added: 1, modified: 2 };
  items.sort(
    (x, y) =>
      order[x.status] - order[y.status] ||
      x.ifcType.localeCompare(y.ifcType) ||
      x.name.localeCompare(y.name),
  );

  return {
    items,
    unchangedCount,
    counts: {
      added: items.filter((i) => i.status === "added").length,
      removed: items.filter((i) => i.status === "removed").length,
      modified: items.filter((i) => i.status === "modified").length,
    },
  };
}
