#!/usr/bin/env node
// POC step 3: quality gate for the rendered film. Any failure fails the job (clear messages).
//   - ffprobe: 1080x1920, h264, 30 fps, one AAC stream, container duration within 0.15 s of audio
//   - volumedetect mean_volume between -30 and -12 dB
//   - blackdetect d=0.2 pix_th=0.10 finds zero black segments
//   - 8 evenly spaced PNG frames: Pillow grayscale std >= 8 each, frames not identical
//   - upstream readcheck passed at 9:16
//
// Usage: node poc/qc.mjs <style> [mp4]
import fs from "node:fs";
import path from "node:path";
import { ROOT, OUT, PYTHON, log, writeJson, readJson, run, ensureDir, exists, parseJsonLoose } from "./lib.mjs";
import { runReadcheck } from "../core/render/readcheck.mjs";
import { launchHeadlessBrowser } from "../core/render/browser.mjs";

const style = process.argv[2];
const mp4 = process.argv[3] ? path.resolve(process.argv[3]) : path.join(OUT, "film.mp4");
if (!style) {
  console.error("Usage: node poc/qc.mjs <style> [mp4]");
  process.exit(2);
}

ensureDir(path.join(OUT, "state"));
ensureDir(path.join(OUT, "qc"));
ensureDir(path.join(OUT, "logs"));
const STATE_FILE = path.join(OUT, "state", "qc.json");
const REPORT_FILE = path.join(OUT, "qc", "report.json");
const t0 = Date.now();
const round = (x, n = 3) => Number(Number(x).toFixed(n));

const tryRead = (p) => {
  try {
    return readJson(p);
  } catch {
    return null;
  }
};
const ttsState = tryRead(path.join(OUT, "state", "tts.json"));
const renderState = tryRead(path.join(OUT, "state", "render.json"));

const checks = [];
const add = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail: String(detail) });
const writeState = () => {
  const failed = checks.filter((c) => !c.ok).map((c) => c.name);
  writeJson(STATE_FILE, {
    step: "qc",
    ok: failed.length === 0,
    style,
    job: process.env.POC_JOB || "",
    failed,
    seconds: round((Date.now() - t0) / 1000, 2),
  });
};

if (!exists(mp4)) {
  add("mp4 exists", false, `missing: ${mp4}`);
  writeState();
  console.error("::error::QC failed: out/film.mp4 is missing");
  process.exit(1);
}

// ---------- ffprobe ----------
const probe = run("ffprobe", [
  "-v",
  "error",
  "-show_entries",
  "format=duration,size,bit_rate:stream=index,codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,nb_frames,pix_fmt,channels,sample_rate,duration,bit_rate",
  "-of",
  "json",
  mp4,
]);
const info = parseJsonLoose(probe.stdout);
if (!info) {
  add("ffprobe readable", false, (probe.stderr || probe.errText || "no output").slice(-400));
  writeState();
  console.error("::error::QC failed: ffprobe could not read the MP4");
  process.exit(1);
}
const streams = info.streams || [];
const vStreams = streams.filter((s) => s.codec_type === "video");
const aStreams = streams.filter((s) => s.codec_type === "audio");
const video = vStreams[0] || null;
const audio = aStreams[0] || null;
const fmtDur = Number(info.format && info.format.duration);
const parseFps = (rate) => {
  const [a, b] = String(rate || "0/1").split("/").map(Number);
  return b ? a / b : a || 0;
};
const fps = video ? parseFps(video.r_frame_rate) || parseFps(video.avg_frame_rate) : 0;
let frames = video && video.nb_frames && /^\d+$/.test(String(video.nb_frames)) ? Number(video.nb_frames) : 0;
if (!frames) {
  const counted = run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "default=noprint_wrappers=1:nokey=1", mp4]);
  const n = Number(String(counted.stdout).trim());
  if (Number.isFinite(n) && n > 0) frames = n;
}
const audioDur = audio && Number.isFinite(Number(audio.duration)) && Number(audio.duration) > 0 ? Number(audio.duration) : null;
const durDelta = audioDur !== null && Number.isFinite(fmtDur) ? Math.abs(fmtDur - audioDur) : null;

add("one video stream", vStreams.length === 1, `${vStreams.length} video stream(s)`);
add(
  "1080x1920",
  Boolean(video && video.width === 1080 && video.height === 1920),
  video ? `${video.width}x${video.height}` : "no video stream"
);
add("h264", Boolean(video && video.codec_name === "h264"), video ? `${video.codec_name} ${video.pix_fmt || ""}`.trim() : "no video stream");
add("30 fps", video && Math.abs(fps - 30) < 0.01, `r_frame_rate=${video ? video.r_frame_rate : "n/a"} (${fps.toFixed(3)} fps), avg=${video ? video.avg_frame_rate : "n/a"}`);
add(
  "one aac stream",
  aStreams.length === 1 && audio && audio.codec_name === "aac",
  audio ? `${aStreams.length} audio stream(s): ${audio.codec_name} ${audio.channels}ch ${audio.sample_rate}Hz ${audio.bit_rate || "?"} bps` : `${aStreams.length} audio stream(s)`
);
add(
  "duration within 0.15s of audio",
  durDelta !== null && durDelta <= 0.15,
  durDelta !== null
    ? `container=${fmtDur.toFixed(3)}s audio=${audioDur.toFixed(3)}s delta=${durDelta.toFixed(3)}s (video stream=${video && video.duration ? video.duration : "n/a"})`
    : `container=${Number.isFinite(fmtDur) ? fmtDur.toFixed(3) : "n/a"}s audio stream duration=${audio && audio.duration ? audio.duration : "missing"}`
);

// ---------- blackdetect + volumedetect ----------
const av = run("ffmpeg", ["-hide_banner", "-nostats", "-i", mp4, "-vf", "blackdetect=d=0.2:pix_th=0.10", "-af", "volumedetect", "-f", "null", "-"]);
const avText = av.stderr || "";
const blacks = [];
{
  const re = /black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)/g;
  let m;
  while ((m = re.exec(avText))) blacks.push({ start: Number(m[1]), end: Number(m[2]), duration: Number(m[3]) });
}
const mv = /mean_volume:\s*(-?[\d.]+|-?inf) dB/.exec(avText);
const xv = /max_volume:\s*(-?[\d.]+|-?inf) dB/.exec(avText);
const meanDb = mv ? (mv[1] === "-inf" ? -999 : Number(mv[1])) : null;
const maxDb = xv ? (xv[1] === "-inf" ? -999 : Number(xv[1])) : null;
add(
  "mean volume -30..-12 dB",
  meanDb !== null && meanDb > -30 && meanDb < -12,
  `mean_volume=${meanDb} dB, max_volume=${maxDb} dB`
);
add("blackdetect zero segments", blacks.length === 0, blacks.length ? `${blacks.length} segment(s): ${JSON.stringify(blacks.slice(0, 4))}` : "0 segments (d=0.2, pix_th=0.10)");
if (av.status !== 0) {
  log(`warning: ffmpeg analysis exited ${av.status}: ${(av.stderr || "").slice(-300)}`);
}

// ---------- 8 evenly spaced PNG frames ----------
const framesDir = path.join(OUT, "frames");
fs.rmSync(framesDir, { recursive: true, force: true });
ensureDir(framesDir);
const framePaths = [];
const N = 8;
for (let i = 0; i < N; i++) {
  const t = Math.min(Math.max(0, fmtDur - 0.12), (fmtDur * (i + 0.5)) / N);
  const p = path.join(framesDir, `frame-${String(i + 1).padStart(2, "0")}-t${t.toFixed(2)}s.png`);
  const r = run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-ss", t.toFixed(3), "-i", mp4, "-frames:v", "1", "-an", p]);
  if (r.status === 0 && exists(p)) framePaths.push(p);
  else log(`frame extract failed at t=${t.toFixed(2)}s: ${(r.stderr || "").slice(-200)}`);
}
add("8 frames extracted", framePaths.length === N, `${framePaths.length}/${N} PNG frames in out/frames/`);

let stats = null;
if (framePaths.length === N) {
  const r = run(PYTHON, [path.join(ROOT, "poc", "frame_stats.py"), ...framePaths]);
  stats = parseJsonLoose(r.stdout);
  if (!stats) log(`warning: frame_stats.py failed: ${(r.stderr || r.stdout || "").slice(-300)}`);
}
if (stats) {
  const stds = stats.frames.map((f) => f.std);
  const minStd = Math.min(...stds);
  add("frame std >= 8", minStd >= 8, `std per frame: [${stds.join(", ")}] (min=${minStd})`);
  const distinct = stats.diffs.filter((d) => d > 0.1).length;
  add(
    "frames not identical",
    stats.diffs.length >= 1 && stats.maxDiff > 0.1,
    `consecutive mean abs diffs: [${stats.diffs.join(", ")}] (min=${stats.minDiff}, max=${stats.maxDiff}, distinctPairs=${distinct}/${stats.diffs.length})`
  );
} else {
  add("frame std >= 8", false, "frame stats unavailable (frames missing or Pillow/NumPy failed)");
  add("frames not identical", false, "frame stats unavailable (frames missing or Pillow/NumPy failed)");
}

// ---------- upstream readcheck at 9:16 ----------
let readcheck = null;
const rcStart = Date.now();
try {
  const browser = await launchHeadlessBrowser();
  try {
    const rep = await runReadcheck({ target: style, aspects: ["9:16"], samples: 12, browserInstance: browser });
    readcheck = {
      passed: rep.passed === true,
      samples: 12,
      detail: rep.aspects["9:16"] || null,
      seconds: round((Date.now() - rcStart) / 1000, 2),
    };
  } finally {
    await browser.close();
  }
} catch (e) {
  readcheck = { passed: false, samples: 12, error: String(e.message || e), seconds: round((Date.now() - rcStart) / 1000, 2) };
}
writeJson(path.join(OUT, "qc", "readcheck.json"), readcheck);
if (readcheck.detail) {
  const d = readcheck.detail;
  add(
    "readcheck passed",
    readcheck.passed,
    `passed=${d.passed} minPixelStd=${d.minPixelStd} maxMotionDiff=${d.maxMotionDiff} issues=${d.issues.length}${d.issues.length ? " :: " + d.issues.slice(0, 6).join(" | ") : ""}`
  );
} else {
  add("readcheck passed", false, `readcheck error: ${readcheck.error || "no detail"}`);
}

// ---------- report ----------
const failed = checks.filter((c) => !c.ok);
const report = {
  job: process.env.POC_JOB || "",
  style,
  extraChromeArgs: process.env.EXTRA_CHROME_ARGS || "",
  mp4,
  sizeBytes: info.format ? Number(info.format.size) : null,
  formatDuration: Number.isFinite(fmtDur) ? fmtDur : null,
  audioDuration: audioDur,
  durationDelta: durDelta,
  frames,
  fps: round(fps, 4),
  wallSeconds: renderState ? renderState.wallSeconds : null,
  sPerFrame: renderState ? renderState.sPerFrame : null,
  engine: ttsState ? ttsState.enginePrinted : null,
  tts: ttsState,
  passed: failed.length === 0,
  failed: failed.map((c) => c.name),
  checks,
  volume: { meanDb, maxDb },
  blackSegments: blacks,
  frameStats: stats,
  frames: framePaths,
  readcheck,
  video,
  audio,
};
writeJson(REPORT_FILE, report);
writeState();

for (const c of checks) log(`${c.ok ? "PASS" : "FAIL"} ${c.name}: ${c.detail}`);
log(`QC ${report.passed ? "PASSED" : "FAILED"} (${checks.length - failed.length}/${checks.length} checks)`);
if (!report.passed) {
  console.error("::error::QC failed for " + style + ": " + failed.map((c) => `${c.name} (${c.detail})`).join(" || "));
  process.exit(1);
}
