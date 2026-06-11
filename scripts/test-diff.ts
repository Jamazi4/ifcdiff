import { readFileSync } from "node:fs";
import { loadIfcModel } from "../lib/loadIfc";
import { computeDiff } from "../lib/diff";

async function main() {
  const t0 = Date.now();
  const log = (msg: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);

  log("loading before.ifc");
  const before = await loadIfcModel(new Uint8Array(readFileSync("before.ifc")), {
    onProgress: log,
  });
  log(`before: ${before.elements.size} products, ${before.geometry.size} with geometry`);

  log("loading after.ifc");
  const after = await loadIfcModel(new Uint8Array(readFileSync("after.ifc")), {
    onProgress: log,
  });
  log(`after: ${after.elements.size} products, ${after.geometry.size} with geometry`);

  log("diffing");
  const diff = computeDiff(before, after);
  log(
    `added=${diff.counts.added} removed=${diff.counts.removed} ` +
      `modified=${diff.counts.modified} unchanged=${diff.unchangedCount}`,
  );

  for (const item of diff.items.slice(0, 30)) {
    console.log(`  [${item.status}] ${item.ifcType} "${item.name}" ${item.globalId}`);
    for (const c of item.changes.slice(0, 5)) console.log(`      ${c}`);
  }
  if (diff.items.length > 30) console.log(`  ... and ${diff.items.length - 30} more`);

  // Sanity: a sample element's data
  const sample = [...after.elements.values()].find((e) => Object.keys(e.psets).length > 0);
  if (sample) {
    console.log(`\nsample element: ${sample.ifcType} "${sample.name}"`);
    console.log("  attrs:", JSON.stringify(sample.attrs));
    console.log("  psets:", JSON.stringify(sample.psets).slice(0, 400));
    console.log("  typeRef:", JSON.stringify(sample.typeRef));
    console.log("  container:", JSON.stringify(sample.container));
    console.log("  aggregate:", JSON.stringify(sample.aggregate));
    console.log("  classifications:", JSON.stringify(sample.classifications));
    console.log("  materials:", JSON.stringify(sample.materials));
  }

  // Relationship coverage stats across the whole model
  const stats = { typeRef: 0, container: 0, aggregate: 0, classifications: 0, materials: 0 };
  for (const e of after.elements.values()) {
    if (e.typeRef) stats.typeRef++;
    if (e.container) stats.container++;
    if (e.aggregate) stats.aggregate++;
    if (e.classifications.length) stats.classifications++;
    if (e.materials.length) stats.materials++;
  }
  console.log("\nrelationship coverage (after):", JSON.stringify(stats));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
