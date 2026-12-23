#!/usr/bin/env node
/**
 * tools/gate.mjs — post-render gate for an explainer build.
 *
 * Fails (exit 1) on ANY of:
 *  1. ffprobe: 1080x1920, h264, 30 fps, exactly one video + one AAC audio stream,
 *     |video duration - audio duration| <= 0.15 s
 *  2. volumedetect: mean volume between -30 and -12 dB
 *  3. silencedetect (-40 dB, d=1.5): no silence longer than 1.5 s, except the
 *     final 0.8 s tail
 *  4. blackdetect: zero black segments
 *  5. 8 evenly spaced frames: each gray std >= 8 and no two consecutive frames
 *     identical (mean abs diff >= 0.5); frames are saved to <outDir>/frames/
 *  6. caption sync: for every scene the first caption cue starts within 0.15 s
 *     of that scene's first spoken word (timings.json + cue list, cross-checked
 *     against captions.srt); captions obey <= 2 lines and <= 7 words per line.
 *
 * Usage: node tools/gate.mjs <outDir>
 * Writes <outDir>/qc-report.json and prints a summary.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { REPO_ROOT, resolvePythonBin } from "../core/render/server.mjs";

const toPosix = (p) => p.split(path.sep).join("/");
const tailText = (s, n = 1200) => {
  const t = String(s || "").trim();
  return t.length > n ? "..." + t.slice(-n) : t;
};

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024, ...opts });
  return { status: res.status, stdout: res.stdout || "", stderr: res.stderr || "", error: res.error ? res.error.message : null };
}

function parseRate(r) {
  if (!r || typeof r !== "string") return NaN;
  const [a, b] = r.split("/").map(Number);
  if (!Number.isFinite(a)) return NaN;
  return b ? a / b : a;
}

function parseSrt(text) {
  const blocks = text.replace(/\r/g, "").trim().split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split("\n");
    if (lines.length < 3) continue;
    const m = /^(\d+):(\d+):(\d+),(\d+)\s*-->\s*(\d+):(\d+):(\d+),(\d+)$/.exec(lines[1].trim());
    if (!m) continue;
    const toSec = (h, mi, s, ms) => Number(h) * 3600 + Number(mi) * 60 + Number(s) + Number(ms) / 1000;
    cues.push({ start: toSec(m[1], m[2], m[3], m[4]), end: toSec(m[5], m[6], m[7], m[8]), lines: lines.slice(2) });
  }
  return cues;
}

function main() {
  process.chdir(REPO_ROOT);
  const outArg = process.argv.slice(2).find((a) => !a.startsWith("--"));
  if (!outArg) {
    console.error("Usage: node tools/gate.mjs <outDir>");
    process.exit(2);
  }
  const outDirAbs = path.resolve(REPO_ROOT, outArg);
  const outRel = toPosix(path.relative(REPO_ROOT, outDirAbs));
  const finalAbs = path.join(outDirAbs, "final.mp4");
  const issues = [];
  const fail = (msg) => issues.push(msg);

  for (const f of ["final.mp4", "timings.json", "captions.srt"]) {
    if (!fs.existsSync(path.join(outDirAbs, f))) {
      console.error(`GATE FAILED: missing ${outRel}/${f}`);
      process.exit(1);
    }
  }
  const timings = JSON.parse(fs.readFileSync(path.join(outDirAbs, "timings.json"), "utf8"));
  const report = {
    passed: false,
    video: `${outRel}/final.mp4`,
    expectedDuration: timings.duration,
    generatedAt: new Date().toISOString(),
    checks: {},
    issues,
  };

  // ---------------------------------------------------------------- 1. ffprobe
  const fp = run("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", toPosix(path.relative(REPO_ROOT, finalAbs))]);
  const ff = { passed: false };
  if (fp.status !== 0 || fp.error) {
    fail(`ffprobe failed: ${fp.error || tailText(fp.stderr)}`);
    ff.error = fp.error || tailText(fp.stderr);
  } else {
    const info = JSON.parse(fp.stdout);
    const vStreams = (info.streams || []).filter((s) => s.codec_type === "video");
    const aStreams = (info.streams || []).filter((s) => s.codec_type === "audio");
    const v = vStreams[0] || {};
    const a = aStreams[0] || {};
    const fps = parseRate(v.avg_frame_rate);
    const rFps = parseRate(v.r_frame_rate);
    const fmtDur = Number(info.format && info.format.duration);
    const vDur = Number.isFinite(Number(v.duration)) && Number(v.duration) > 0 ? Number(v.duration) : fmtDur;
    const aDur = Number.isFinite(Number(a.duration)) && Number(a.duration) > 0 ? Number(a.duration) : fmtDur;
    ff.videoStreams = vStreams.length;
    ff.audioStreams = aStreams.length;
    ff.videoCodec = v.codec_name;
    ff.audioCodec = a.codec_name;
    ff.width = v.width;
    ff.height = v.height;
    ff.pixFmt = v.pix_fmt;
    ff.avgFrameRate = v.avg_frame_rate;
    ff.rFrameRate = v.r_frame_rate;
    ff.fps = Number.isFinite(fps) ? Number(fps.toFixed(3)) : null;
    ff.nbFrames = Number(v.nb_frames || 0) || null;
    ff.videoDuration = Number.isFinite(vDur) ? Number(vDur.toFixed(3)) : null;
    ff.audioDuration = Number.isFinite(aDur) ? Number(aDur.toFixed(3)) : null;
    ff.formatDuration = Number.isFinite(fmtDur) ? Number(fmtDur.toFixed(3)) : null;
    ff.audioSampleRate = Number(a.sample_rate || 0) || null;
    ff.audioChannels = Number(a.channels || 0) || null;
    ff.durationDelta = Number.isFinite(vDur) && Number.isFinite(aDur) ? Number(Math.abs(vDur - aDur).toFixed(3)) : null;

    if (vStreams.length !== 1) fail(`ffprobe: expected exactly 1 video stream, found ${vStreams.length}`);
    if (aStreams.length !== 1) fail(`ffprobe: expected exactly 1 audio stream, found ${aStreams.length}`);
    if (v.codec_name !== "h264") fail(`ffprobe: video codec is "${v.codec_name}", expected h264`);
    if (v.width !== 1080 || v.height !== 1920) fail(`ffprobe: video is ${v.width}x${v.height}, expected 1080x1920`);
    if (!(Math.abs(fps - 30) < 0.01) || !(Math.abs(rFps - 30) < 0.01)) fail(`ffprobe: frame rate is avg=${v.avg_frame_rate} r=${v.r_frame_rate}, expected 30 fps`);
    if (v.pix_fmt !== "yuv420p") fail(`ffprobe: pixel format is "${v.pix_fmt}", expected yuv420p`);
    if (a.codec_name !== "aac") fail(`ffprobe: audio codec is "${a.codec_name}", expected aac`);
    if (ff.durationDelta === null || ff.durationDelta > 0.15) fail(`ffprobe: |video - audio duration| = ${ff.durationDelta}s > 0.15s (video ${ff.videoDuration}s, audio ${ff.audioDuration}s)`);
    if (ff.nbFrames !== null && ff.nbFrames !== Math.round(timings.duration * 30)) {
      fail(`ffprobe: video has ${ff.nbFrames} frames, expected ${Math.round(timings.duration * 30)} (duration ${timings.duration}s at 30 fps)`);
    }
    ff.passed = !issues.some((i) => i.startsWith("ffprobe:"));
  }
  report.checks.ffprobe = ff;

  const audioDurForSilence = ff.audioDuration || timings.duration;

  // ---------------------------------------------------------------- 2. volumedetect
  const vol = { passed: false };
  {
    const r = run("ffmpeg", ["-hide_banner", "-nostats", "-i", toPosix(path.relative(REPO_ROOT, finalAbs)), "-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"]);
    const text = (r.stderr || "") + (r.stdout || "");
    const mean = /mean_volume:\s*(-?[\d.]+)\s*dB/.exec(text);
    const max = /max_volume:\s*(-?[\d.]+)\s*dB/.exec(text);
    vol.meanDb = mean ? Number(mean[1]) : null;
    vol.maxDb = max ? Number(max[1]) : null;
    if (r.status !== 0) fail(`volumedetect: ffmpeg exited ${r.status}: ${tailText(r.stderr)}`);
    else if (vol.meanDb === null) fail(`volumedetect: no mean_volume in ffmpeg output: ${tailText(text)}`);
    else if (vol.meanDb < -30 || vol.meanDb > -12) fail(`volumedetect: mean volume ${vol.meanDb} dB is outside [-30, -12] dB`);
    vol.passed = !issues.some((i) => i.startsWith("volumedetect:"));
  }
  report.checks.volume = vol;

  // ---------------------------------------------------------------- 3. silencedetect
  const sil = { passed: false, thresholdDb: -40, minDuration: 1.5, allowedTail: 0.8, events: [] };
  {
    const r = run("ffmpeg", ["-hide_banner", "-nostats", "-i", toPosix(path.relative(REPO_ROOT, finalAbs)), "-map", "0:a:0", "-af", "silencedetect=noise=-40dB:d=1.5", "-f", "null", "-"]);
    const text = (r.stderr || "") + (r.stdout || "");
    const starts = [...text.matchAll(/silence_start:\s*(-?[\d.]+)/g)].map((m) => Number(m[1]));
    const ends = [...text.matchAll(/silence_end:\s*(-?[\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/g)].map((m) => ({ end: Number(m[1]), dur: Number(m[2]) }));
    starts.forEach((s, i) => {
      const e = ends[i];
      const end = e ? e.end : audioDurForSilence;
      const dur = e ? e.dur : Math.max(0, audioDurForSilence - s);
      const trailing = end >= audioDurForSilence - 0.12;
      const allowed = trailing && dur <= sil.allowedTail + 0.1;
      sil.events.push({ start: Number(s.toFixed(3)), end: Number(end.toFixed(3)), duration: Number(dur.toFixed(3)), trailing, allowed });
    });
    if (r.status !== 0) fail(`silencedetect: ffmpeg exited ${r.status}: ${tailText(r.stderr)}`);
    for (const ev of sil.events) {
      if (ev.duration > sil.minDuration && !ev.allowed) {
        fail(`silencedetect: silence ${ev.start}s..${ev.end}s lasts ${ev.duration}s (> 1.5s and not the final tail)`);
      } else if (ev.trailing && ev.duration > sil.allowedTail + 0.1) {
        fail(`silencedetect: final trailing silence lasts ${ev.duration}s (> allowed ${sil.allowedTail}s tail)`);
      }
    }
    sil.passed = !issues.some((i) => i.startsWith("silencedetect:"));
  }
  report.checks.silence = sil;

  // ---------------------------------------------------------------- 4. blackdetect
  const blk = { passed: false, segments: [] };
  {
    const r = run("ffmpeg", ["-hide_banner", "-nostats", "-i", toPosix(path.relative(REPO_ROOT, finalAbs)), "-vf", "blackdetect=d=0.1:pix_th=0.10", "-an", "-f", "null", "-"]);
    const text = (r.stderr || "") + (r.stdout || "");
    for (const m of text.matchAll(/black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)\s+black_duration:\s*([\d.]+)/g)) {
      blk.segments.push({ start: Number(m[1]), end: Number(m[2]), duration: Number(m[3]) });
    }
    if (r.status !== 0) fail(`blackdetect: ffmpeg exited ${r.status}: ${tailText(r.stderr)}`);
    if (blk.segments.length > 0) fail(`blackdetect: found ${blk.segments.length} black segment(s): ${JSON.stringify(blk.segments.slice(0, 5))}`);
    blk.passed = !issues.some((i) => i.startsWith("blackdetect:"));
  }
  report.checks.black = blk;

  // ---------------------------------------------------------------- 5. 8 evenly spaced frames
  const frames = { passed: false, count: 8, dir: `${outRel}/frames`, rows: [] };
  {
    const framesDir = path.join(outDirAbs, "frames");
    fs.rmSync(framesDir, { recursive: true, force: true });
    fs.mkdirSync(framesDir, { recursive: true });
    const dur = Number(ff.videoDuration || timings.duration);
    const frameFiles = [];
    for (let k = 0; k < 8; k++) {
      const t = Number((((k + 0.5) / 8) * dur).toFixed(3));
      const name = `frame-${String(k + 1).padStart(2, "0")}.png`;
      const abs = path.join(framesDir, name);
      const r = run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-ss", String(t), "-i", toPosix(path.relative(REPO_ROOT, finalAbs)), "-frames:v", "1", toPosix(path.relative(REPO_ROOT, abs))]);
      if (r.status !== 0 || !fs.existsSync(abs)) {
        fail(`frames: could not extract frame at ${t}s: ${tailText(r.stderr)}`);
      } else {
        frameFiles.push({ file: `${outRel}/frames/${name}`, t });
      }
    }
    if (frameFiles.length === 8) {
      const py = `
import json, sys
import numpy as np
from PIL import Image
rows = []
prev = None
for path in sys.argv[1:]:
    arr = np.asarray(Image.open(path).convert("L"), dtype=np.float32)
    std = float(arr.std())
    diff = None if prev is None else float(np.abs(arr - prev).mean())
    rows.append({"std": round(std, 2), "diffFromPrev": None if diff is None else round(diff, 3)})
    prev = arr
print(json.dumps(rows))
`;
      const r = run(resolvePythonBin({ imaging: true }), ["-c", py, ...frameFiles.map((f) => path.join(REPO_ROOT, f.file))]);
      if (r.status !== 0) {
        fail(`frames: Pillow stats failed: ${tailText(r.stderr)}`);
      } else {
        const stats = JSON.parse(r.stdout.trim());
        stats.forEach((st, i) => {
          const row = { index: i + 1, frame: frameFiles[i].file, t: frameFiles[i].t, grayStd: st.std, diffFromPrev: st.diffFromPrev };
          frames.rows.push(row);
          if (row.grayStd < 8) fail(`frames: frame ${i + 1} (t=${row.t}s) gray std ${row.grayStd} < 8`);
          if (i > 0 && (row.diffFromPrev === null || row.diffFromPrev < 0.5)) {
            fail(`frames: frame ${i + 1} is identical/near-identical to frame ${i} (mean abs diff ${row.diffFromPrev})`);
          }
        });
      }
    }
    frames.passed = !issues.some((i) => i.startsWith("frames:"));
  }
  report.checks.frames = frames;

  // ---------------------------------------------------------------- 6. caption sync assertion
  const sync = { passed: false, toleranceSec: 0.15, maxAbsErrorMs: null, rows: [], srtMatches: false };
  {
    const srtPath = path.join(outDirAbs, "captions.srt");
    const srtCues = parseSrt(fs.readFileSync(srtPath, "utf8"));
    const cues = timings.cues || [];
    let srtOk = srtCues.length === cues.length;
    if (srtOk) {
      for (let i = 0; i < cues.length; i++) {
        if (Math.abs(srtCues[i].start - cues[i].start) > 0.002 || Math.abs(srtCues[i].end - cues[i].end) > 0.002 ||
            JSON.stringify(srtCues[i].lines) !== JSON.stringify(cues[i].lines)) {
          srtOk = false;
          fail(`sync: captions.srt cue ${i + 1} does not match timings.json cues`);
          break;
        }
      }
    } else {
      fail(`sync: captions.srt has ${srtCues.length} cues but timings.json has ${cues.length}`);
    }
    sync.srtMatches = srtOk;

    let maxAbs = 0;
    timings.scenes.forEach((sc, i) => {
      const scCues = cues.filter((q) => q.scene === i);
      const firstCue = scCues[0];
      const firstWord = sc.words && sc.words[0];
      if (!firstWord) { fail(`sync: scene ${i} has no words`); return; }
      if (!firstCue) { fail(`sync: scene ${i} has no caption cue`); return; }
      const errMs = Number(((firstCue.start - firstWord.start) * 1000).toFixed(1));
      maxAbs = Math.max(maxAbs, Math.abs(errMs));
      const row = {
        scene: i,
        title: sc.title,
        sceneStart: sc.start,
        firstWord: firstWord.text,
        firstWordStart: firstWord.start,
        firstCueStart: firstCue.start,
        firstCueText: firstCue.lines.join(" / "),
        errorMs: errMs,
        absErrorMs: Math.abs(errMs),
        cuesInScene: scCues.length,
      };
      sync.rows.push(row);
      if (Math.abs(firstCue.start - firstWord.start) > sync.toleranceSec + 1e-9) {
        fail(`sync: scene ${i} first caption cue starts at ${firstCue.start}s but first spoken word "${firstWord.text}" starts at ${firstWord.start}s (error ${errMs} ms > 150 ms)`);
      }
      // caption structural rules + containment inside the scene
      for (const q of scCues) {
        if (q.lines.length < 1 || q.lines.length > 2) fail(`sync: scene ${i} cue ${q.index} has ${q.lines.length} lines (max 2)`);
        for (const line of q.lines) {
          const n = line.trim().split(/\s+/).filter(Boolean).length;
          if (n > 7) fail(`sync: scene ${i} cue ${q.index} line "${line}" has ${n} words (max 7)`);
        }
        if (q.start < sc.start - 0.002 || q.end > sc.end + 0.002 || q.end <= q.start) {
          fail(`sync: scene ${i} cue ${q.index} (${q.start}..${q.end}) lies outside its scene (${sc.start}..${sc.end})`);
        }
      }
    });
    sync.maxAbsErrorMs = Number(maxAbs.toFixed(1));
    sync.passed = !issues.some((i) => i.startsWith("sync:"));
  }
  report.checks.sync = sync;

  // optional: include dense QA verdict if it already ran (not part of this gate's pass/fail)
  const densePath = path.join(outDirAbs, "dense-readcheck.json");
  if (fs.existsSync(densePath)) {
    try {
      const d = JSON.parse(fs.readFileSync(densePath, "utf8"));
      report.checks.denseReadcheck = { passed: !!d.passed, samples: d.samples, maxOverlapRatio: d.maxOverlapRatio, issues: (d.issues || []).length };
    } catch { /* ignore */ }
  }

  report.passed = issues.length === 0;
  fs.writeFileSync(path.join(outDirAbs, "qc-report.json"), JSON.stringify(report, null, 2) + "\n", "utf8");

  console.log("================ POST-RENDER GATE ================");
  console.log(`video: ${report.video}`);
  console.log(`ffprobe: ${ff.passed ? "PASS" : "FAIL"}  ${ff.width}x${ff.height} ${ff.videoCodec}/${ff.audioCodec} fps=${ff.fps} streams=${ff.videoStreams}v+${ff.audioStreams}a frames=${ff.nbFrames} video=${ff.videoDuration}s audio=${ff.audioDuration}s delta=${ff.durationDelta}s`);
  console.log(`volumedetect: ${vol.passed ? "PASS" : "FAIL"}  mean=${vol.meanDb} dB max=${vol.maxDb} dB (allowed -30..-12)`);
  console.log(`silencedetect: ${sil.passed ? "PASS" : "FAIL"}  events=${sil.events.length} ${JSON.stringify(sil.events)}`);
  console.log(`blackdetect: ${blk.passed ? "PASS" : "FAIL"}  segments=${blk.segments.length}`);
  console.log(`frames: ${frames.passed ? "PASS" : "FAIL"}  std=[${frames.rows.map((r) => r.grayStd).join(", ")}] diffs=[${frames.rows.map((r) => r.diffFromPrev).filter((d) => d !== null).join(", ")}]`);
  console.log(`sync: ${sync.passed ? "PASS" : "FAIL"}  maxAbsError=${sync.maxAbsErrorMs} ms (tolerance ${sync.toleranceSec * 1000} ms)`);
  for (const row of sync.rows) {
    console.log(`  scene ${row.scene}: word "${row.firstWord}" @ ${row.firstWordStart}s | cue "${row.firstCueText}" @ ${row.firstCueStart}s | error ${row.errorMs} ms`);
  }
  if (report.checks.denseReadcheck) {
    const d = report.checks.denseReadcheck;
    console.log(`dense readcheck: ${d.passed ? "PASS" : "FAIL"} samples=${d.samples} maxOverlap=${d.maxOverlapRatio} issues=${d.issues}`);
  }
  if (issues.length) {
    console.log(`GATE FAILED (${issues.length} issue${issues.length === 1 ? "" : "s"}):`);
    for (const i of issues) console.log("  - " + i);
    process.exit(1);
  }
  console.log(`GATE PASSED: all checks green`);
}

try {
  main();
} catch (err) {
  console.error("GATE ERROR: " + (err && err.stack ? err.stack : err));
  process.exit(1);
}
