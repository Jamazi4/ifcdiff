// Browser smoke test: load samples, compare, screenshot the diff view.
import { chromium } from "playwright-core";

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("console", (msg) => msg.type() === "error" && errors.push(msg.text()));
page.on("pageerror", (err) => errors.push(String(err)));

await page.goto("http://localhost:3000", { waitUntil: "networkidle", timeout: 60000 });
await page.waitForSelector("text=IFC Diff Viewer", { timeout: 30000 });

// Upload the local test models (repo root, gitignored) via the file pickers.
await page.setInputFiles('input[type="file"] >> nth=0', "before.ifc");
await page.setInputFiles('input[type="file"] >> nth=1', "after.ifc");
await page.click('button:has-text("Compare")');
await page.waitForSelector("text=unchanged", { timeout: 180000 });
await page.waitForTimeout(2500); // let the 3D scene render a few frames

await page.screenshot({ path: "/tmp/ifcdiff-1-overview.png" });

// Click the first diff item -> should select + zoom
await page.click(".diff-item");
await page.waitForTimeout(1200); // camera tween
await page.screenshot({ path: "/tmp/ifcdiff-2-zoomed.png" });

const summary = await page.textContent(".summary");
console.log("SUMMARY:", summary.trim());
console.log("CONSOLE ERRORS:", errors.length ? errors.join("\n") : "(none)");
await browser.close();
