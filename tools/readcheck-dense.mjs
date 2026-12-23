#!/usr/bin/env node
/**
 * tools/readcheck-dense.mjs
 *
 * Dense text QA wrapper for templates/explainer2d (does NOT edit upstream
 * core/render/readcheck.mjs). It samples window.__EXPLAINER_READCHECK__(t)
 * every 0.4 s across the whole film and fails on:
 *   - text boxes outside the frame (edge padding 14 px) at alpha >= 0.45;
 *   - caption-role text outside the 9:16 safe area;
 *   - text-on-text overlap (intersection / smaller box area > 0.10) when both
 *     boxes have alpha >= 0.55 (stricter than upstream's 0.32 threshold);
 *   - a frame with no registered text at all;
 *   - JS page errors.
 *
 * Usage: node tools/readcheck-dense.mjs <outDir> [--step 0.4]
 *   reads <outDir>/timings.json and <outDir>/scene.json, writes
 *   <outDir>/dense-readcheck.json, exits 1 on any issue.
 */

import fs from "node:fs";
import path from "node:path";
import { startStaticServer, REPO_ROOT } from "../core/render/server.mjs";
import { launchHeadlessBrowser, resolveTargetUrl } from "../core/render/browser.mjs";

const EDGE_PAD = 14;
const OVERLAP_FAIL = 0.10;
const ALPHA_OFFSCREEN = 0.45;
const ALPHA_COLLIDE = 0.55;

function overlapRatio(a, b) {
  const ix0 = Math.max(a.x0, b.x0), iy0 = Math.max(a.y0, b.y0);
  const ix1 = Math.min(a.x1, b.x1), iy1 = Math.min(a.y1, b.y1);
  const iw = Math.max(0, ix1 - ix0), ih = Math.max(0, iy1 - iy0);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(1, (a.x1 - a.x0) * (a.y1 - a.y0));
  const areaB = Math.max(1, (b.x1 - b.x0) * (b.y1 - b.y0));
  return inter / Math.min(areaA, areaB);
}

async function main() {
  process.chdir(REPO_ROOT);
  const args = process.argv.slice(2);
  const stepIdx = args.indexOf("--step");
  const step = stepIdx >= 0 ? Number(args[stepIdx + 1]) : 0.4;
  const positional = args.filter((a, i) => !a.startsWith("--") && !(stepIdx >= 0 && i === stepIdx + 1));
  if (!positional.length) {
    console.error("Usage: node tools/readcheck-dense.mjs <outDir> [--step 0.4]");
    process.exit(2);
  }
  const outDirAbs = path.resolve(REPO_ROOT, positional[0]);
  const outRel = path.relative(REPO_ROOT, outDirAbs).split(path.sep).join("/");
  if (!fs.existsSync(path.join(outDirAbs, "timings.json"))) throw new Error(`missing ${outRel}/timings.json`);
  if (!fs.existsSync(path.join(outDirAbs, "scene.json"))) throw new Error(`missing ${outRel}/scene.json`);

  const target = `templates/explainer2d/index.html?scene=${outRel}/scene.json&timings=${outRel}/timings.json`;
  const resolved = resolveTargetUrl(target, "", REPO_ROOT);
  const srv = await startStaticServer({ rootDir: REPO_ROOT, extraMount: resolved.extraMount });
  const browser = await launchHeadlessBrowser();
  const report = {
    target, step, passed: true, samples: 0, duration: 0,
    textBoxesChecked: 0, maxOverlapRatio: 0, pairsOver1pct: 0,
    issues: [], worstOverlaps: [], pageErrors: [], consoleErrors: [],
  };
  try {
    const context = await browser.newContext({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 0.5 });
    const page = await context.newPage();
    page.on("pageerror", (e) => report.pageErrors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error") report.consoleErrors.push(m.text()); });
    const extraQ = resolved.extraQuery ? `&${resolved.extraQuery}` : "";
    const url = `${srv.baseUrl}${resolved.urlPath}?aspect=${encodeURIComponent("9:16")}&capture=1${extraQ}`;
    await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
    try {
      await page.waitForFunction(() => window.READY === true && typeof window.__EXPLAINER_READCHECK__ === "function", null, { timeout: 20000 });
    } catch (e) {
      const loadErr = await page.evaluate(() => window.__EXPLAINER_LOAD_ERROR__ || null).catch(() => null);
      throw new Error(`template did not become READY: ${loadErr || e.message}`);
    }
    const dur = await page.evaluate(() => Number(window.DUR || 0));
    report.duration = dur;
    const times = [];
    for (let t = 0; t < dur - 1e-6; t += step) times.push(Number(Math.min(dur - 0.02, t).toFixed(3)));
    if (!times.length || times[times.length - 1] < dur - 0.05) times.push(Number((dur - 0.04).toFixed(3)));
    const overlaps = [];
    for (const t of times) {
      const snap = await page.evaluate((sec) => window.__EXPLAINER_READCHECK__(sec), t);
      report.samples += 1;
      const texts = snap.texts || [];
      report.textBoxesChecked += texts.length;
      if (texts.length === 0) report.issues.push(`[t=${t}s] no registered text at all`);
      for (const box of texts) {
        if (box.alpha < ALPHA_OFFSCREEN) continue;
        if (box.x0 < EDGE_PAD || box.x1 > snap.width - EDGE_PAD || box.y0 < EDGE_PAD || box.y1 > snap.height - EDGE_PAD) {
          report.issues.push(`[t=${t}s] text out of frame: "${box.text.slice(0, 40)}" (${box.x0},${box.y0})-(${box.x1},${box.y1}) vs ${snap.width}x${snap.height}`);
        }
        if (box.role === "caption") {
          const s = snap.safe;
          if (box.x0 < s.left - 1 || box.x1 > s.right + 1 || box.y0 < s.top - 1 || box.y1 > s.bottom + 1) {
            report.issues.push(`[t=${t}s] caption outside safe area: "${box.text.slice(0, 40)}" (${box.x0},${box.y0})-(${box.x1},${box.y1}) safe=(${s.left},${s.top})-(${s.right},${s.bottom})`);
          }
        }
      }
      for (let a = 0; a < texts.length; a++) {
        for (let b = a + 1; b < texts.length; b++) {
          const ta = texts[a], tb = texts[b];
          if (ta.alpha < ALPHA_COLLIDE || tb.alpha < ALPHA_COLLIDE) continue;
          if (ta.role === "stamp" || tb.role === "stamp") continue;
          const ratio = overlapRatio(ta, tb);
          if (ratio > report.maxOverlapRatio) report.maxOverlapRatio = Number(ratio.toFixed(3));
          if (ratio > 0.01) {
            report.pairsOver1pct += 1;
            const rec = { t, ratio: Number(ratio.toFixed(3)), a: `${ta.role}:"${ta.text.slice(0, 32)}"`, b: `${tb.role}:"${tb.text.slice(0, 32)}"` };
            overlaps.push(rec);
            if (ratio > OVERLAP_FAIL) {
              report.issues.push(`[t=${t}s] text overlap ${(ratio * 100).toFixed(0)}%: ${rec.a} overlaps ${rec.b}`);
            }
          }
        }
      }
    }
    overlaps.sort((x, y) => y.ratio - x.ratio);
    report.worstOverlaps = overlaps.slice(0, 10);
    if (report.pageErrors.length) {
      for (const m of report.pageErrors) report.issues.push(`JS pageerror: ${m}`);
    }
    report.passed = report.issues.length === 0;
    await context.close();
  } finally {
    await browser.close();
    await srv.close();
  }
  report.issues = report.issues.slice(0, 200);
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(outDirAbs, "dense-readcheck.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(`DENSE READCHECK ${report.passed ? "PASS" : "FAIL"}: samples=${report.samples} step=${step}s texts=${report.textBoxesChecked} maxOverlap=${report.maxOverlapRatio} pairs>1%=${report.pairsOver1pct} issues=${report.issues.length}`);
  for (const i of report.issues.slice(0, 25)) console.log("  - " + i);
  if (!report.passed) process.exit(1);
}

main().catch((err) => {
  console.error("DENSE READCHECK ERROR: " + (err && err.stack ? err.stack : err));
  process.exit(1);
});
