// Copies the web-ifc wasm binaries into public/ so the browser can fetch them.
// Runs on postinstall; public/wasm is not committed.
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const webIfcDir = dirname(require.resolve("web-ifc"));
const target = join(root, "public", "wasm");

mkdirSync(target, { recursive: true });
for (const file of ["web-ifc.wasm", "web-ifc-mt.wasm"]) {
  copyFileSync(join(webIfcDir, file), join(target, file));
  console.log(`copied ${file} -> public/wasm/`);
}
