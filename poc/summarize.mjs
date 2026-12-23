#!/usr/bin/env node
// POC step 5: write this job's row + details into $GITHUB_STEP_SUMMARY (or stdout).
// Usage: node poc/summarize.mjs [--failures]
import fs from "node:fs";
import path from "node:path";
import { OUT } from "./lib.mjs";

const failuresOnly = process.argv.includes("--failures");
const tryRead = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};
const tts = tryRead(path.join(OUT, "state", "tts.json"));
const render = tryRead(path.join(OUT, "state", "render.json"));
const qc = tryRead(path.join(OUT, "state", "qc.json"));
const report = tryRead(path.join(OUT, "qc", "report.json"));

const job = process.env.POC_JOB || (report && report.job) || (render && render.job) || "?";
const style = process.env.STYLE || (report && report.style) || (render && render.style) || (tts && tts.style) || "?";
const extra = process.env.EXTRA_CHROME_ARGS !== undefined ? process.env.EXTRA_CHROME_ARGS : "";
const passed = Boolean(tts && tts.ok && render && render.ok && qc && qc.ok && report && report.passed);
const checkMap = {};
for (const c of (report && report.checks) || []) checkMap[c.name] = c;

const mark = (b) => (b === undefined || b === null ? "skipped" : b ? "PASS" : "FAIL");
const cols = [
  ["TTS engine", tts ? tts.enginePrinted === "edge-tts" && tts.enginePayload === "edge-tts" : undefined],
  ["WAV audible", tts ? tts.wavNotSilent : undefined],
  ["1080x1920", checkMap["1080x1920"] ? checkMap["1080x1920"].ok : report || qc ? false : undefined],
  ["h264", checkMap["h264"] ? checkMap["h264"].ok : report || qc ? false : undefined],
  ["30 fps", checkMap["30 fps"] ? checkMap["30 fps"].ok : report || qc ? false : undefined],
  ["one AAC", checkMap["one aac stream"] ? checkMap["one aac stream"].ok : report || qc ? false : undefined],
  ["Duration", checkMap["duration within 0.15s of audio"] ? checkMap["duration within 0.15s of audio"].ok : report || qc ? false : undefined],
  ["Mean vol", checkMap["mean volume -30..-12 dB"] ? checkMap["mean volume -30..-12 dB"].ok : report || qc ? false : undefined],
  ["Black 0", checkMap["blackdetect zero segments"] ? checkMap["blackdetect zero segments"].ok : report || qc ? false : undefined],
  ["Frame std", checkMap["frame std >= 8"] ? checkMap["frame std >= 8"].ok : report || qc ? false : undefined],
  ["Not identical", checkMap["frames not identical"] ? checkMap["frames not identical"].ok : report || qc ? false : undefined],
  ["Readcheck", checkMap["readcheck passed"] ? checkMap["readcheck passed"].ok : report || qc ? false : undefined],
];

const v = (x, d = 2) => (x === undefined || x === null || x === "" ? "n/a" : typeof x === "number" ? Number(x).toFixed(d) : String(x));
const fmtNum = (x, d = 2) => (x === undefined || x === null || !Number.isFinite(Number(x)) ? "n/a" : Number(x).toFixed(d));

const failures = [];
if (tts && !tts.ok && tts.error) failures.push(`TTS: ${tts.error}`);
if (!tts) failures.push("TTS: step did not run");
if (render && !render.ok) failures.push(`Render: ${render.error || "failed"} (rc=${render.rc}, wall=${v(render.wallSeconds, 1)}s)`);
if (!render && tts && tts.ok) failures.push("Render: step did not run");
if (qc && !qc.ok) {
  const names = (report && report.failed) || qc.failed || [];
  failures.push(`QC: ${names.join(", ")}`);
  for (const c of (report && report.checks) || []) if (!c.ok) failures.push(`  - ${c.name}: ${c.detail}`);
}
if (!qc && tts && tts.ok && render && render.ok) failures.push("QC: step did not run");

if (failuresOnly) {
  for (const f of failures) console.log(f);
  process.exit(0);
}

const L = [];
L.push(`### POC job ${job}: ${style}`);
L.push("");
L.push("| Job | Engine | Frames | Wall s | s/frame | Overall | " + cols.map(([n]) => n).join(" | ") + " |");
L.push("|---|---|---|---|---|---|" + cols.map(() => "---").join("|") + "|");
L.push(
  `| ${job} | ${tts ? v(tts.enginePrinted) : "n/a"} | ${render && render.frames ? render.frames : "n/a"} | ${v(render && render.wallSeconds, 1)} | ${
    render && render.sPerFrame !== null && render && render.sPerFrame !== undefined ? fmtNum(render.sPerFrame, 3) : "n/a"
  } | ${passed ? "PASS" : "FAIL"} | ` + cols.map(([, b]) => mark(b)).join(" | ") + " |"
);
L.push("");
L.push(`- style: \`${style}\`; EXTRA_CHROME_ARGS=\`${extra || "(empty)"}\`; browser args actually used: \`${(tts && tts.extraChromeArgs) || "(empty)"}\``);
if (tts) {
  const m = tts.meta || {};
  L.push(
    `- built-in script: "${m.title || "?"}" (${m.duration || "?"}s style timeline, ${m.narrationWords || "?"} narration words); TTS engine printed=\`${v(tts.enginePrinted)}\` payload=\`${v(tts.enginePayload)}\`; tts.wav ${v(tts.wavDuration, 2)}s, mean ${v(tts.wavMeanDb, 1)} dB, max ${v(tts.wavMaxDb, 1)} dB; word boundaries=${v(tts.words, 0)}; tts_align took ${v(tts.ttsSeconds, 1)}s; ok=${tts.ok}`
  );
}
if (render) {
  const vid = render.video || {};
  const aud = render.audio || {};
  L.push(
    `- build-film: rc=${v(render.rc, 0)}, wall=${v(render.wallSeconds, 1)}s, frames=${v(render.frames, 0)}, s/frame=${fmtNum(render.sPerFrame, 3)}, mp4=${v(render.mp4Duration, 3)}s, ${vid.width || "?"}x${vid.height || "?"} ${vid.codec_name || "?"} ${vid.r_frame_rate || "?"}, audio=${aud.codec_name || "?"} ${v(aud.channels, 0)}ch ${v(aud.sample_rate, 0)}Hz ${v(aud.duration, 3)}s; size=${render.sizeBytes ? (render.sizeBytes / 1048576).toFixed(2) + " MB" : "n/a"}; ok=${render.ok}`
  );
}
if (report) {
  const vv = report.volume || {};
  const fs2 = report.frameStats;
  const rc = report.readcheck || {};
  const rd = rc.detail || {};
  L.push(
    `- ffprobe QC: container=${v(report.formatDuration, 3)}s, audio=${v(report.audioDuration, 3)}s, delta=${v(report.durationDelta, 3)}s; mean_volume=${vv.meanDb} dB, max_volume=${vv.maxDb} dB; black segments=${(report.blackSegments || []).length}`
  );
  if (fs2) {
    L.push(`- frames: std=[${fs2.frames.map((f) => f.std).join(", ")}]; consecutive mean abs diffs=[${fs2.diffs.join(", ")}]`);
  }
  L.push(
    `- readcheck (9:16, ${v(rc.samples, 0)} samples): passed=${v(rd.passed)}, minPixelStd=${v(rd.minPixelStd)}, maxMotionDiff=${v(rd.maxMotionDiff)}, issues=${rd.issues ? rd.issues.length : "n/a"}${rd.issues && rd.issues.length ? " :: " + rd.issues.slice(0, 4).join(" | ") : ""}`
  );
}
if (failures.length) {
  L.push("");
  L.push("**Failures**");
  for (const f of failures) L.push(`- ${f}`);
}
L.push("");
const md = L.join("\n");

const target = process.env.GITHUB_STEP_SUMMARY;
if (target) fs.appendFileSync(target, md + "\n", "utf8");
else console.log(md);
