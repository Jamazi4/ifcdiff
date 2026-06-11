# IFC Diff Viewer

A web-based 3D viewer that compares two IFC models and visualizes the differences.
Everything runs client-side: [web-ifc](https://github.com/ThatOpen/engine_web-ifc)
(WASM) parses the IFC files in the browser, a TypeScript diff engine compares the
models by GlobalId, and Three.js renders the result.

![stack](https://img.shields.io/badge/Next.js%20%2B%20Three.js%20%2B%20web--ifc-blue)

## Features

- Load a **before** and an **after** IFC file — IFC2x3, IFC4 and IFC4x1–4x3
  (4x1/4x2 are parsed via the 4x3 schema). Plain STEP `.ifc` only, no
  `.ifcXML`/`.ifczip`.
- Diff by GlobalId: **added** (green), **removed** (red), **modified** (orange),
  unchanged shown as a transparent gray shell.
- Modified elements report what changed: direct attributes, property-set /
  quantity values, geometry (the old shape is shown as a red ghost), type
  assignment, spatial container, aggregate parent, classification references
  and material associations — the same categories as IfcOpenShell's `ifcdiff`,
  plus materials.
- Clickable diff list — selecting an item zooms the camera to the element and
  outlines it; clicking an element in the 3D scene finds it in the list.
- Per-status visibility toggles, text filter over name/type/GlobalId/changes.
- Georeferenced models (huge coordinates) are rebased around the scene center
  to avoid float32 jitter.

## Usage

```bash
npm install
npm run dev      # http://localhost:3000
```

Pick the two `.ifc` files and press **Compare**. Files are parsed entirely in
the browser and never leave your machine. The web-ifc wasm binaries are copied
into `public/wasm/` automatically on `npm install`.

## Scripts

- `npm run test-diff` — headless smoke test: parses `before.ifc` / `after.ifc`
  from the repo root (local files, not committed) and prints the diff summary
  (uses the same loader/diff code as the browser).
- `npm run test-rels` — synthetic fixture test covering type / container /
  aggregate / classification / material changes and type-pset inheritance.
- `node scripts/smoke-browser.mjs` — drives the running dev server in headless
  Chrome, uploading `before.ifc` / `after.ifc` from the repo root, and
  screenshots the diff view (requires `google-chrome`).

## How the diff works

For every `IfcProduct` in both files (feature elements such as openings are
excluded, matching IFCOpenShell's ifcdiff), the loader extracts:

1. **Direct attributes** — primitive STEP attributes (Name, Tag, ObjectType,
   PredefinedType, …); entity references and OwnerHistory are ignored since
   express IDs are not stable across files.
2. **Property sets** — one pass over `IfcRelDefinesByProperties`, collecting
   `IfcPropertySingleValue.NominalValue` and quantity `*Value` attributes.
   Psets defined on the assigned type (`IfcTypeObject.HasPropertySets`) are
   inherited; instance psets of the same name override them.
3. **Relationships** — type assignment (`IfcRelDefinesByType`), spatial
   container (`IfcRelContainedInSpatialStructure`), aggregate parent
   (`IfcRelAggregates`), classifications (`IfcRelAssociatesClassification`,
   compared by system + Identification/ItemReference) and materials
   (`IfcRelAssociatesMaterial`, flattening layer/profile/constituent sets with
   layer thicknesses and order). Related entities are compared by GlobalId, so
   renaming a storey does not flag every element it contains.
4. **Geometry hash** — FNV-1a over quantized tessellated vertices, indices and
   placement matrices, order-independent across an element's parts.

Numbers are rounded (6 significant digits for values, ~1/1000 model unit for
vertices) so serialization noise between authoring tools (`0.0` vs `0.`) does
not produce false positives. Elements present in only one file become
added/removed; matching GlobalIds with differing data become modified, with a
human-readable change list (`Pset_X.Prop: a → b`).

## License

[MIT](LICENSE). Note that the [web-ifc](https://github.com/ThatOpen/engine_web-ifc)
dependency is licensed under MPL-2.0.
