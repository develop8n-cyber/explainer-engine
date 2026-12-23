#!/usr/bin/env node
/**
 * tools/summarize.mjs — markdown summary for an explainer build.
 * Reads <outDir>/{build-report,qc-report,dense-readcheck,voice-report}.json and
 * timings.json (whatever exists), writes <outDir>/summary.md and appends the
 * same markdown to $GITHUB_STEP_SUMMARY when that variable is set.
 *
 * Usage: node tools/summarize.mjs <outDir>
 */

import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../core/render/server.mjs";

const outArg = process.argv.slice(2).find((a) => !a.startsWith("--"));
if (!outArg) {
  console.error("Usage: node tools/summarize.mjs <outDir>");
  process.exit(2);
}
const outDirAbs = path.resolve(REPO_ROOT, outArg);
const readJson = (name) => {
  const p = path.join(outDirAbs, name);
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; }
};
const build = readJson("build-report.json");
const qc = readJson("qc-report.json");
const dense = readJson("dense-readcheck.json");
const voice = readJson("voice-report.json");
const timings = readJson("timings.json");

const name = path.basename(outDirAbs);
const title = (timings && timings.title) || (build && build.title) || "(build did not get this far)";
const L = [];
const yn = (b) => (b === true ? "PASS" : b === false ? "FAIL" : "n/a");

L.push(`## Explainer 2D — ${title}`);
L.push("");
if (build) {
  L.push("| field | value |");
  L.push("| --- | --- |");
  L.push(`| scene file | \`${build.sceneFile}\` |`);
  L.push(`| voice | \`${build.voice}\` |`);
  L.push(`| duration | ${build.duration} s (${build.frames} frames @ ${build.fps} fps) |`);
  L.push(`| format | ${build.width}x${build.height}, 9:16 |`);
  L.push(`| TTS | ${(build.tts || []).map((t) => `${t.engine} (${t.duration}s, ${t.words} words)`).join("; ")} |`);
  L.push(`| render wall time | ${build.render.wallSeconds} s |`);
  L.push(`| seconds / frame | ${build.render.secondsPerFrame} |`);
  L.push(`| total build wall time | ${build.timing.totalWallSeconds} s |`);
  L.push(`| mix | bgm ${build.bgm.style} gain ${build.bgm.gain}, voice offset ${build.bgm.voiceOffset}, duck ${build.bgm.duckDb} dB, loudnorm ${build.bgm.loudnorm} |`);
} else {
  L.push("_build-report.json is missing — the build step failed before finishing._");
}
L.push("");
if (qc) {
  L.push(`### Gate: ${qc.passed ? "PASS" : "FAIL"}`);
  L.push("");
  L.push("| check | result | detail |");
  L.push("| --- | --- | --- |");
  const c = qc.checks || {};
  if (c.ffprobe) {
    const f = c.ffprobe;
    L.push(`| ffprobe | ${yn(f.passed)} | ${f.width}x${f.height} ${f.videoCodec}/${f.audioCodec}, fps ${f.fps}, ${f.videoStreams} video + ${f.audioStreams} audio stream(s), video ${f.videoDuration}s vs audio ${f.audioDuration}s (delta ${f.durationDelta}s) |`);
  }
  if (c.volume) L.push(`| volumedetect mean | ${yn(c.volume.passed)} | mean ${c.volume.meanDb} dB, max ${c.volume.maxDb} dB (allowed -30..-12) |`);
  if (c.silence) L.push(`| silencedetect | ${yn(c.silence.passed)} | events: ${(c.silence.events || []).length ? JSON.stringify(c.silence.events) : "none > 1.5 s"} |`);
  if (c.black) L.push(`| blackdetect | ${yn(c.black.passed)} | ${(c.black.segments || []).length} black segment(s) |`);
  if (c.frames) L.push(`| 8 frames | ${yn(c.frames.passed)} | gray std [${(c.frames.rows || []).map((r) => r.grayStd).join(", ")}]; min std 8 |`);
  if (c.sync) L.push(`| caption sync | ${yn(c.sync.passed)} | max first-phrase error ${c.sync.maxAbsErrorMs} ms (tolerance ${c.sync.toleranceSec * 1000} ms), srt matches timings: ${c.sync.srtMatches} |`);
  if (c.denseReadcheck) L.push(`| dense readcheck | ${yn(c.denseReadcheck.passed)} | ${c.denseReadcheck.samples} samples every 0.4 s, max overlap ${c.denseReadcheck.maxOverlapRatio}, ${c.denseReadcheck.issues} issue(s) |`);
  L.push("");
  const issues = qc.issues || [];
  if (issues.length) {
    L.push("Gate issues:");
    for (const i of issues) L.push(`- ${i}`);
    L.push("");
  }
} else {
  L.push("_qc-report.json is missing — the gate did not run._");
  L.push("");
}
if (dense) {
  L.push(`### Dense text QA: ${dense.passed ? "PASS" : "FAIL"}`);
  L.push("");
  L.push("- samples: " + dense.samples + " every " + dense.step + " s over " + dense.duration + " s");
  L.push("- text boxes checked: " + dense.textBoxesChecked);
  L.push("- max overlap ratio: " + dense.maxOverlapRatio + " (pairs over 1%: " + dense.pairsOver1pct + ")");
  if ((dense.issues || []).length) {
    L.push("- issues:");
    for (const i of dense.issues.slice(0, 15)) L.push("  - " + i);
  }
  L.push("");
}
if (timings && Array.isArray(timings.scenes)) {
  L.push("### Caption phrase start vs first spoken word");
  L.push("");
  L.push("| scene | title | first word | word start (s) | first caption phrase | phrase start (s) | error (ms) |");
  L.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const sc of timings.scenes) {
    const cue = (timings.cues || []).find((q) => q.scene === sc.index);
    const w = sc.words && sc.words[0];
    if (!cue || !w) continue;
    const errMs = Math.round((cue.start - w.start) * 10000) / 10;
    L.push(`| ${sc.index} | ${sc.title} | "${w.text}" | ${w.start.toFixed(3)} | ${cue.lines.join(" / ")} | ${cue.start.toFixed(3)} | ${errMs} |`);
  }
  L.push("");
}
if (voice && Array.isArray(voice.scenes)) {
  L.push("### Voice clips (silence check)");
  L.push("");
  L.push("| scene | file | clip duration (s) | placed at (s) | RMS dBFS | peak dBFS | silent |");
  L.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const s of voice.scenes) {
    L.push(`| ${s.index} | \`${s.file}\` | ${s.clipDuration} | ${s.placedAt} | ${s.rmsDbfs} | ${s.peakDbfs} | ${s.silent ? "YES" : "no"} |`);
  }
  L.push("");
}
L.push("");

const md = L.join("\n") + "\n";
fs.writeFileSync(path.join(outDirAbs, "summary.md"), md, "utf8");
process.stdout.write(md);
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md, "utf8");
}
