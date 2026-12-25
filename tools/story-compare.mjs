#!/usr/bin/env node
/**
 * tools/story-compare.mjs
 *
 * Side-by-side comparison of two builds of the SAME story (quality=high vs
 * quality=low): render wall time, s/frame, peak RSS, output size, duration and
 * gate pass/fail. Writes <highDir>/quality-compare.json and prints a table.
 *
 * Usage: node tools/story-compare.mjs <highDir> <lowDir>
 */
import fs from "node:fs";
import path from "node:path";

const [, , highArg, lowArg] = process.argv;
if (!highArg || !lowArg) {
  console.error("Usage: node tools/story-compare.mjs <highDir> <lowDir>");
  process.exit(2);
}

const r3 = (x) => (Number.isFinite(Number(x)) ? Number(Number(x).toFixed(3)) : null);
const readJson = (p) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : null);

function peakRssMb(dir) {
  const p = path.join(dir, "time.log");
  if (!fs.existsSync(p)) return null;
  const m = /Maximum resident set size \(kbytes\):\s*(\d+)/.exec(fs.readFileSync(p, "utf8"));
  return m ? Number((Number(m[1]) / 1024).toFixed(1)) : null;
}

function side(dir) {
  const build = readJson(path.join(dir, "build-report.json"));
  const render = readJson(path.join(dir, "render-info.json"));
  const qc = readJson(path.join(dir, "qc-report.json"));
  const mp4 = path.join(dir, "final.mp4");
  const info = (render && render.info) || {};
  return {
    dir: dir.split(path.sep).join("/"),
    quality: build ? build.quality : null,
    rendererSettings: {
      antialias: info.antialias ?? null,
      shadows: info.shadows ?? null,
      shadowMapSize: info.shadowMapSize ?? null,
      shadowMapType: info.shadowMapType ?? null,
      toneMapping: info.toneMapping ?? null,
      glRenderer: info.renderer ?? null,
    },
    duration: build ? build.duration : null,
    frames: build ? build.frames : null,
    renderWallSeconds: build && build.render ? build.render.wallSeconds : null,
    secondsPerFrame: build && build.render ? build.render.secondsPerFrame : null,
    totalBuildWallSeconds: build && build.timing ? build.timing.totalWallSeconds : null,
    peakRssMb: peakRssMb(dir),
    finalMp4Mb: fs.existsSync(mp4) ? Number((fs.statSync(mp4).size / 1024 / 1024).toFixed(2)) : null,
    gatePassed: qc ? qc.passed : null,
    gateIssues: qc ? qc.issues.length : null,
    pageErrors: render ? render.pageErrors.length : null,
    consoleErrors: render ? render.consoleErrors.length : null,
    contextLost: info.contextLost ?? null,
    meanVolumeDb: qc && qc.checks && qc.checks.volume ? qc.checks.volume.meanDb : null,
    freezeSegments: qc && qc.checks && qc.checks.freeze ? qc.checks.freeze.segments.length : null,
    blackSegments: qc && qc.checks && qc.checks.black ? qc.checks.black.segments.length : null,
  };
}

const high = side(highArg);
const low = side(lowArg);
const delta = {
  renderWallSeconds: r3((low.renderWallSeconds ?? 0) - (high.renderWallSeconds ?? 0)),
  secondsPerFrame: r3((low.secondsPerFrame ?? 0) - (high.secondsPerFrame ?? 0)),
  peakRssMb: r3((low.peakRssMb ?? 0) - (high.peakRssMb ?? 0)),
  finalMp4Mb: r3((low.finalMp4Mb ?? 0) - (high.finalMp4Mb ?? 0)),
};
const result = { generatedAt: new Date().toISOString(), sameStory: high.duration === low.duration && high.frames === low.frames, high, low, delta };
const outAbs = path.join(highArg, "quality-compare.json");
fs.writeFileSync(outAbs, JSON.stringify(result, null, 2) + "\n", "utf8");

console.log("================ HIGH vs LOW (same story, same timing) ================");
const rows = [
  ["render wall (s)", high.renderWallSeconds, low.renderWallSeconds],
  ["s/frame", high.secondsPerFrame, low.secondsPerFrame],
  ["total build wall (s)", high.totalBuildWallSeconds, low.totalBuildWallSeconds],
  ["peak RSS (MB)", high.peakRssMb, low.peakRssMb],
  ["final.mp4 (MB)", high.finalMp4Mb, low.finalMp4Mb],
  ["gate passed", high.gatePassed, low.gatePassed],
  ["gate issues", high.gateIssues, low.gateIssues],
  ["antialias", high.rendererSettings.antialias, low.rendererSettings.antialias],
  ["shadows", high.rendererSettings.shadows, low.rendererSettings.shadows],
  ["shadowMapSize", high.rendererSettings.shadowMapSize, low.rendererSettings.shadowMapSize],
];
for (const [k, h, l] of rows) console.log(`  ${String(k).padEnd(24)} high=${String(h).padEnd(10)} low=${String(l)}`);
console.log(`  written: ${outAbs.split(path.sep).join("/")}`);
