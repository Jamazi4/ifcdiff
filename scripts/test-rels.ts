// Synthetic fixture test for relationship diffing: type assignment, container,
// aggregate, classification, material, and type-pset inheritance.
import { loadIfcModel } from "../lib/loadIfc";
import { computeDiff } from "../lib/diff";

function ifcFile(body: string): Uint8Array {
  return new TextEncoder().encode(
    `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('test.ifc','2026-06-11T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${body}
ENDSEC;
END-ISO-10303-21;
`,
  );
}

const common = `
#10=IFCPROJECT('PROJ00000000000000000A',$,'Project',$,$,$,$,$,$);
#20=IFCBUILDINGSTOREY('STOREY0000000000000001',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#21=IFCBUILDINGSTOREY('STOREY0000000000000002',$,'Level 2',$,$,$,$,$,.ELEMENT.,3.);
#52=IFCRELAGGREGATES('RAGG000000000000000001',$,$,$,#10,(#20,#21));
#30=IFCWALL('WALL000000000000000001',$,'Wall A',$,$,$,$,$,$);
#42=IFCPROPERTYSINGLEVALUE('Rating',$,IFCLABEL('A'),$);
#43=IFCPROPERTYSINGLEVALUE('Rating',$,IFCLABEL('B'),$);
#41=IFCPROPERTYSET('PSET00000000000000000A',$,'Pset_FromType',$,(#42));
#44=IFCPROPERTYSET('PSET00000000000000000B',$,'Pset_FromType',$,(#43));
#40=IFCWALLTYPE('WTYPE00000000000000001',$,'WT1',$,$,(#41),$,$,$,.SOLIDWALL.);
#45=IFCWALLTYPE('WTYPE00000000000000002',$,'WT2',$,$,(#44),$,$,$,.SOLIDWALL.);
#60=IFCMATERIAL('Concrete',$,$);
#62=IFCMATERIAL('Steel',$,$);
#70=IFCCLASSIFICATION('Uniclass','2015',$,'Uniclass 2015',$,$,$);
#71=IFCCLASSIFICATIONREFERENCE($,'EF_25_10','Walls',#70,$,$);
#73=IFCCLASSIFICATIONREFERENCE($,'EF_25_30','Special walls',#70,$,$);
`;

const before = ifcFile(`${common}
#50=IFCRELDEFINESBYTYPE('RDTYPE0000000000000001',$,$,$,(#30),#40);
#51=IFCRELCONTAINEDINSPATIALSTRUCTURE('RCONT00000000000000001',$,$,$,(#30),#20);
#61=IFCRELASSOCIATESMATERIAL('RMAT000000000000000001',$,$,$,(#30),#60);
#72=IFCRELASSOCIATESCLASSIFICATION('RCLS000000000000000001',$,$,$,(#30),#71);
`);

// after: wall re-typed (WT2 also carries a changed type pset), moved to Level 2,
// re-materialized to Steel, re-classified.
const after = ifcFile(`${common}
#50=IFCRELDEFINESBYTYPE('RDTYPE0000000000000001',$,$,$,(#30),#45);
#51=IFCRELCONTAINEDINSPATIALSTRUCTURE('RCONT00000000000000001',$,$,$,(#30),#21);
#61=IFCRELASSOCIATESMATERIAL('RMAT000000000000000001',$,$,$,(#30),#62);
#72=IFCRELASSOCIATESCLASSIFICATION('RCLS000000000000000001',$,$,$,(#30),#73);
`);

const expected = [
  'Type: IfcWallType "WT1" → IfcWallType "WT2"',
  'Container: IfcBuildingStorey "Level 1" → IfcBuildingStorey "Level 2"',
  "Classification removed: Uniclass 2015 EF_25_10 Walls",
  "Classification added: Uniclass 2015 EF_25_30 Special walls",
  "Material removed: Concrete",
  "Material added: Steel",
  "Pset_FromType.Rating: A → B",
];

async function main() {
  const a = await loadIfcModel(before);
  const b = await loadIfcModel(after);
  const diff = computeDiff(a, b);

  const wall = diff.items.find((i) => i.globalId === "WALL000000000000000001");
  if (!wall) throw new Error("wall not reported as modified");
  console.log("wall changes:");
  for (const c of wall.changes) console.log("  " + c);

  let failed = false;
  for (const e of expected) {
    if (!wall.changes.includes(e)) {
      console.error(`MISSING: ${e}`);
      failed = true;
    }
  }
  const expectModified = ["WALL000000000000000001"];
  const reported = diff.items.map((i) => i.globalId).sort();
  if (JSON.stringify(reported) !== JSON.stringify(expectModified)) {
    console.error(`unexpected diff items (false positives?): ${reported.join(", ")}`);
    failed = true;
  }
  if (failed) process.exit(1);
  console.log("\nall relationship diff checks passed");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
