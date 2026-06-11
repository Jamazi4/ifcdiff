import type { ElementData, EntityRef, PrimValue } from "./types";

export type RowState = "same" | "changed" | "added" | "removed";

export interface CompareRow {
  label: string;
  /** null = not present on that side (vs "—" which is an explicit null value). */
  before: string | null;
  after: string | null;
  state: RowState;
}

export interface CompareSection {
  title: string;
  rows: CompareRow[];
  changedCount: number;
}

function fmt(v: PrimValue): string {
  return v === null ? "—" : String(v);
}

function makeRow(
  label: string,
  before: string | null,
  after: string | null,
): CompareRow {
  let state: RowState;
  if (before !== null && after !== null) state = before === after ? "same" : "changed";
  else if (before !== null) state = "removed";
  else state = "added";
  return { label, before, after, state };
}

function recordRows(
  a: Record<string, PrimValue> | undefined,
  b: Record<string, PrimValue> | undefined,
): CompareRow[] {
  const keys = [...new Set([...Object.keys(b ?? {}), ...Object.keys(a ?? {})])];
  return keys.map((k) =>
    makeRow(
      k,
      a && k in a ? fmt(a[k]) : null,
      b && k in b ? fmt(b[k]) : null,
    ),
  );
}

/** One row per distinct list value, keeping "after" order, removed values last. */
function listRows(label: string, a: string[] | undefined, b: string[] | undefined): CompareRow[] {
  const as = new Set(a ?? []);
  const bs = new Set(b ?? []);
  const rows: CompareRow[] = [];
  for (const v of bs) rows.push(makeRow(label, as.has(v) ? v : null, v));
  for (const v of as) if (!bs.has(v)) rows.push(makeRow(label, v, null));
  return rows;
}

function section(title: string, rows: CompareRow[]): CompareSection {
  return { title, rows, changedCount: rows.filter((r) => r.state !== "same").length };
}

/**
 * Full side-by-side comparison of an element's data. Either side may be
 * undefined (added/removed elements) - rows then show a single column.
 */
export function buildComparison(
  before: ElementData | undefined,
  after: ElementData | undefined,
): CompareSection[] {
  const sections: CompareSection[] = [];

  const refValue = (r: EntityRef | null | undefined): PrimValue => r?.label ?? null;

  sections.push(
    section("Attributes", [
      makeRow("Entity type", before?.ifcType ?? null, after?.ifcType ?? null),
      ...recordRows(before?.attrs, after?.attrs),
    ]),
  );

  sections.push(
    section("Relationships", [
      ...recordRows(
        before && {
          Type: refValue(before.typeRef),
          Container: refValue(before.container),
          "Aggregate parent": refValue(before.aggregate),
        },
        after && {
          Type: refValue(after.typeRef),
          Container: refValue(after.container),
          "Aggregate parent": refValue(after.aggregate),
        },
      ),
      ...listRows("Classification", before?.classifications, after?.classifications),
      ...listRows("Material", before?.materials, after?.materials),
    ]),
  );

  const psetNames = [
    ...new Set([...Object.keys(after?.psets ?? {}), ...Object.keys(before?.psets ?? {})]),
  ];
  for (const name of psetNames) {
    sections.push(section(name, recordRows(before?.psets[name], after?.psets[name])));
  }

  const geomValue = (e: ElementData | undefined): string | null =>
    e ? (e.hasGeometry ? "present" : "absent") : null;
  const geomRow = makeRow("Tessellated shape", geomValue(before), geomValue(after));
  if (
    geomRow.state === "same" &&
    before &&
    after &&
    before.geomHash !== after.geomHash
  ) {
    geomRow.state = "changed";
    geomRow.before = "shape A";
    geomRow.after = "shape B (differs)";
  }
  sections.push(section("Tessellated geometry", [geomRow]));

  return sections;
}
