#!/usr/bin/env node
/**
 * tools/icon-sheet.mjs
 *
 * Renders templates/explainer2d/icons.html (all 15 actor types with labels) to
 * a PNG with the same headless Chrome used for video frames. Runs in CI; the
 * PNG is uploaded as an artifact.
 *
 * Usage: node tools/icon-sheet.mjs [outDir]   (default out/icon-sheet)
 */
import fs from "node:fs";
import path from "node:path";
import { startStaticServer, REPO_ROOT } from "../core/render/server.mjs";
import { launchHeadlessBrowser } from "../core/render/browser.mjs";

const outDirArg = process.argv.slice(2).find((a) => !a.startsWith("--")) || "out/icon-sheet";
const outDirAbs = path.resolve(REPO_ROOT, outDirArg);
fs.mkdirSync(outDirAbs, { recursive: true });

const srv = await startStaticServer({ rootDir: REPO_ROOT });
const browser = await launchHeadlessBrowser();
try {
  const context = await browser.newContext({ viewport: { width: 1080, height: 1500 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.goto(`${srv.baseUrl}/templates/explainer2d/icons.html`, { waitUntil: "networkidle", timeout: 30000 });
  await page.waitForFunction(() => window.ICON_SHEET_READY === true, null, { timeout: 15000 });
  const info = await page.evaluate(() => ({
    types: window.ICON_SHEET_TYPES || [],
    errors: window.ICON_SHEET_ERRORS || [],
    w: document.getElementById("sheet").width,
    h: document.getElementById("sheet").height,
  }));
  const problems = [...pageErrors, ...info.errors];
  if (problems.length) throw new Error(`icon sheet page errors: ${problems.join("; ")}`);
  if (info.types.length !== 15) throw new Error(`icon sheet shows ${info.types.length} actor types, expected 15`);
  const png = await page.screenshot({ type: "png", fullPage: true });
  const outFile = path.join(outDirAbs, "icon-sheet.png");
  fs.writeFileSync(outFile, png);
  const rel = path.relative(REPO_ROOT, outFile).split(path.sep).join("/");
  console.log(`ICON SHEET OK: ${rel} (${info.w}x${info.h}, ${info.types.length} types: ${info.types.join(", ")}, ${png.length} bytes)`);
  await context.close();
} finally {
  await browser.close();
  await srv.close();
}
