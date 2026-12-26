#!/usr/bin/env node
/**
 * tools/story-gate.mjs — post-render gate for a Story3D build (templates/story3d).
 *
 * Fails (exit 1) on ANY of:
 *  1. ffprobe: 1080x1920, h264, yuv420p, 30 fps, exactly one video + one AAC
 *     audio stream, |video - audio| <= 0.15 s, frame count = round(duration*30).
 *  2. volumedetect: mean volume in [-30, -12] dB.
 *  3. blackdetect: zero black segments (d=0.1, pix_th=0.10).
 *  4. freezedetect: zero frozen segments (n=0.003, d=0.5) — this covers the riddle
 *     pause: the silent hold must keep subtle motion (camera drift, dust, breathing).
 *  5. silence: silencedetect (-50 dB, d=0.5). For every pause scene there must be a
 *     real silent span covering the pause window (start <= pause.start+0.25 s and
 *     end >= pause.end-0.25 s, length >= pause-0.5 s). Other silences > 1.5 s fail.
 *  6. 8 evenly spaced frames: gray std >= 8 and consecutive frames differ
 *     (mean abs diff >= 0.5), saved to <outDir>/frames/.
 *  7. stills: extract frames at 0.5 s, every scene start, mid walk, mid jump, mid
 *     point, mid pause, reveal, last second into <outDir>/stills/ (+ stills.json).
 *     Pause frames at pause.start+0.35 and pause.end-0.35 must differ.
 *  8. captions/sync: SRT matches timings cues; first cue of every spoken scene is
 *     within 0.15 s of its first word; <= 2 lines, <= 7 words per line; no cue
 *     inside a pause; riddle answer never appears in a caption before the reveal.
 *  9. page health: render-info.json has zero page errors, zero console errors,
 *     zero WebGL context losses; the WebGL renderer string is recorded.
 * 10. timing: build-report.json has render wall time + s/frame; time.log
 *     (`/usr/bin/time -v`) has peak RSS.
 *
 * Usage: node tools/story-gate.mjs <outDir>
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

const r3 = (x) => Number(Number(x).toFixed(3));

function main() {
  process.chdir(REPO_ROOT);
  const outArg = process.argv.slice(2).find((a) => !a.startsWith("--"));
  if (!outArg) {
    console.error("Usage: node tools/story-gate.mjs <outDir>");
    process.exit(2);
  }
  const outDirAbs = path.resolve(REPO_ROOT, outArg);
  const outRel = toPosix(path.relative(REPO_ROOT, outDirAbs));
  const finalAbs = path.join(outDirAbs, "final.mp4");
  const finalRel = `${outRel}/final.mp4`;
  const issues = [];
  const fail = (msg) => issues.push(msg);

  for (const f of ["final.mp4", "timings.json", "captions.srt", "story.json"]) {
    if (!fs.existsSync(path.join(outDirAbs, f))) {
      console.error(`GATE FAILED: missing ${outRel}/${f}`);
      process.exit(1);
    }
  }
  const timings = JSON.parse(fs.readFileSync(path.join(outDirAbs, "timings.json"), "utf8"));
  const story = JSON.parse(fs.readFileSync(path.join(outDirAbs, "story.json"), "utf8"));
  const buildReport = fs.existsSync(path.join(outDirAbs, "build-report.json"))
    ? JSON.parse(fs.readFileSync(path.join(outDirAbs, "build-report.json"), "utf8")) : null;
  const renderInfo = fs.existsSync(path.join(outDirAbs, "render-info.json"))
    ? JSON.parse(fs.readFileSync(path.join(outDirAbs, "render-info.json"), "utf8")) : null;
  const pauseScenes = (timings.pauses || []).slice();
  const speakScenes = timings.scenes.filter((s) => !s.silent);
  const revealIdx = story.scenes.findIndex((s) => s.reveal);
  const report = {
    passed: false,
    video: finalRel,
    outDir: outRel,
    title: timings.title,
    format: timings.format,
    quality: timings.quality || (buildReport && buildReport.quality) || null,
    expectedDuration: timings.duration,
    generatedAt: new Date().toISOString(),
    checks: {},
    issues,
  };

  // ---------------------------------------------------------------- 1. ffprobe
  const fp = run("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", finalRel]);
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
    ff.colorRange = v.color_range || null;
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
    const r = run("ffmpeg", ["-hide_banner", "-nostats", "-i", finalRel, "-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"]);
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

  // ---------------------------------------------------------------- 3. blackdetect
  const blk = { passed: false, segments: [] };
  {
    const r = run("ffmpeg", ["-hide_banner", "-nostats", "-i", finalRel, "-vf", "blackdetect=d=0.1:pix_th=0.10", "-an", "-f", "null", "-"]);
    const text = (r.stderr || "") + (r.stdout || "");
    for (const m of text.matchAll(/black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)\s+black_duration:\s*([\d.]+)/g)) {
      blk.segments.push({ start: Number(m[1]), end: Number(m[2]), duration: Number(m[3]) });
    }
    if (r.status !== 0) fail(`blackdetect: ffmpeg exited ${r.status}: ${tailText(r.stderr)}`);
    if (blk.segments.length > 0) fail(`blackdetect: found ${blk.segments.length} black segment(s): ${JSON.stringify(blk.segments.slice(0, 5))}`);
    blk.passed = !issues.some((i) => i.startsWith("blackdetect:"));
  }
  report.checks.black = blk;

  // ---------------------------------------------------------------- 4. freezedetect (covers the pause)
  const frz = { passed: false, noise: "0.003", minDuration: 0.5, segments: [] };
  {
    const r = run("ffmpeg", ["-hide_banner", "-nostats", "-i", finalRel, "-map", "0:v:0", "-vf", "freezedetect=n=0.003:d=0.5", "-an", "-f", "null", "-"]);
    const text = (r.stderr || "") + (r.stdout || "");
    const starts = [...text.matchAll(/freeze_start:\s*([\d.]+)/g)].map((m) => Number(m[1]));
    const ends = [...text.matchAll(/freeze_end:\s*([\d.]+)/g)].map((m) => Number(m[1]));
    const durs = [...text.matchAll(/freeze_duration:\s*([\d.]+)/g)].map((m) => Number(m[1]));
    starts.forEach((s, i) => {
      const end = Number.isFinite(ends[i]) ? ends[i] : null;
      const dur = Number.isFinite(durs[i]) ? durs[i] : (end !== null ? Number((end - s).toFixed(3)) : null);
      frz.segments.push({ start: s, end, duration: dur });
    });
    if (r.status !== 0) fail(`freezedetect: ffmpeg exited ${r.status}: ${tailText(r.stderr)}`);
    if (frz.segments.length > 0) fail(`freezedetect: found ${frz.segments.length} frozen segment(s) (n=0.003, d=0.5): ${JSON.stringify(frz.segments.slice(0, 6))}`);
    frz.passed = !issues.some((i) => i.startsWith("freezedetect:"));
  }
  report.checks.freeze = frz;

  // ---------------------------------------------------------------- 5. silence check for every pause
  const sil = { passed: false, thresholdDb: -50, minDuration: 0.5, toleranceSec: 0.25, events: [], pauseWindows: [], unexpected: [] };
  {
    const r = run("ffmpeg", ["-hide_banner", "-nostats", "-i", finalRel, "-map", "0:a:0", "-af", "silencedetect=noise=-50dB:d=0.5", "-f", "null", "-"]);
    const text = (r.stderr || "") + (r.stdout || "");
    const starts = [...text.matchAll(/silence_start:\s*(-?[\d.]+)/g)].map((m) => Number(m[1]));
    const ends = [...text.matchAll(/silence_end:\s*(-?[\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/g)].map((m) => ({ end: Number(m[1]), dur: Number(m[2]) }));
    if (r.status !== 0) fail(`silence: ffmpeg exited ${r.status}: ${tailText(r.stderr)}`);
    starts.forEach((s, i) => {
      const e = ends[i];
      const end = e ? e.end : audioDurForSilence;
      const dur = e ? e.dur : Math.max(0, audioDurForSilence - s);
      sil.events.push({ start: r3(s), end: r3(end), duration: r3(dur) });
    });
    const lastScene = timings.scenes[timings.scenes.length - 1];
    for (const pz of pauseScenes) {
      const ev = sil.events.find((e) => e.start <= pz.start + sil.toleranceSec && e.end >= pz.end - sil.toleranceSec);
      const row = {
        scene: pz.scene,
        requested: pz.requested,
        pauseStart: pz.start,
        pauseEnd: pz.end,
        covered: !!ev,
        silenceStart: ev ? ev.start : null,
        silenceEnd: ev ? ev.end : null,
        silenceDuration: ev ? ev.duration : null,
        leadsBeforePause: ev ? r3(pz.start - ev.start) : null,
        runsAfterPause: ev ? r3(ev.end - pz.end) : null,
      };
      sil.pauseWindows.push(row);
      if (!ev) {
        fail(`silence: no real silence (-50 dB) covers the pause of scene ${pz.scene} (${pz.start}s..${pz.end}s, ${pz.requested}s requested). Silence events: ${JSON.stringify(sil.events.slice(0, 8))}`);
      } else if (ev.duration < pz.duration - 0.5) {
        fail(`silence: pause scene ${pz.scene} asks for ${pz.duration}s but the real silence lasts only ${ev.duration}s`);
      }
    }
    for (const ev of sil.events) {
      const inPause = pauseScenes.some((pz) => ev.start <= pz.end + sil.toleranceSec && ev.end >= pz.start - sil.toleranceSec);
      if (inPause) continue;
      // trailing silence after the last spoken word of the last scene (clip tail + film tail)
      const lastWordEnd = Number.isFinite(lastScene.lastWordEnd) ? lastScene.lastWordEnd : lastScene.end;
      const trailing = ev.end >= audioDurForSilence - 0.35 && ev.start >= lastWordEnd - 0.15;
      const allowedTail = trailing && ev.duration <= 3.5;
      const row = { ...ev, trailing, allowed: allowedTail };
      sil.unexpected.push(row);
      if (!allowedTail && ev.duration > 1.5) {
        fail(`silence: unexpected silence ${ev.start}s..${ev.end}s lasts ${ev.duration}s (> 1.5s, not a pause scene and not the final tail)`);
      }
    }
    sil.passed = !issues.some((i) => i.startsWith("silence:"));
  }
  report.checks.silence = sil;

  // ---------------------------------------------------------------- 6. 8 evenly spaced frames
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
      const r = run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-ss", String(t), "-i", finalRel, "-frames:v", "1", toPosix(path.relative(REPO_ROOT, abs))]);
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

  // ---------------------------------------------------------------- 7. named stills for self-critique
  const stills = { passed: false, dir: `${outRel}/stills`, items: [], pauseMotion: [] };
  {
    const stillsDir = path.join(outDirAbs, "stills");
    fs.rmSync(stillsDir, { recursive: true, force: true });
    fs.mkdirSync(stillsDir, { recursive: true });
    const dur = Number(ff.videoDuration || timings.duration);
    const clampT = (t) => Math.max(0, Math.min(dur - 0.06, t));
    const plan = [];
    const add = (label, t, note) => plan.push({ label, t: r3(clampT(t)), note });

    add("t00-0.5s", 0.5, "0.5 s into the film (hook, first caption)");
    timings.scenes.forEach((sc, i) => {
      const d = Math.max(0.05, sc.end - sc.start);
      if (sc.silent) return;
      add(`s${i}-start`, sc.start + 0.3, `scene ${i} just after the cut ("${sc.title}")`);
      add(`s${i}-mid`, sc.start + 0.5 * d, `scene ${i} midway ("${sc.title}")`);
      (story.scenes[i].actions || []).forEach((a, k) => {
        const at = a.at ?? 0, ad = a.dur ?? 0.35;
        if (a.action === "walk_to") add(`s${i}-a${k}-walk-mid`, sc.start + (at + ad * 0.5) * d, `scene ${i}: mid walk (${a.actor} to x=${a.x})`);
        else if (a.action === "jump") add(`s${i}-a${k}-jump-apex`, sc.start + (at + ad * 0.5) * d, `scene ${i}: jump apex (${a.actor})`);
        else if (a.action === "point") add(`s${i}-a${k}-point-mid`, sc.start + (at + ad * 0.6) * d, `scene ${i}: pointing ${a.dir || "right"} (${a.actor})`);
        else if (a.action === "appear") add(`s${i}-a${k}-appear-mid`, sc.start + (at + ad * 0.5) * d, `scene ${i}: appearing (${a.actor})`);
        else if (a.action === "turn") add(`s${i}-a${k}-turn-mid`, sc.start + (at + ad * 0.5) * d, `scene ${i}: mid turn to ${a.to || "right"} (${a.actor})`);
        else if (a.action === "fall") add(`s${i}-a${k}-fall-mid`, sc.start + (at + ad * 0.72) * d, `scene ${i}: falling ${a.dir || "right"} (${a.actor})`);
        else if (a.action === "vanish") add(`s${i}-a${k}-vanish-mid`, sc.start + (at + ad * 0.5) * d, `scene ${i}: vanishing (${a.actor})`);
        else if (a.action === "grow") add(`s${i}-a${k}-grow-peak`, sc.start + (at + ad * 0.85) * d, `scene ${i}: grown to ${a.scale ?? 1.5}x (${a.actor})`);
      });
    });
    for (const pz of pauseScenes) {
      add(`pause-s${pz.scene}-start`, pz.start + 0.35, `pause scene ${pz.scene}: 0.35 s in (must not be frozen)`);
      add(`pause-s${pz.scene}-mid`, pz.start + pz.duration * 0.5, `pause scene ${pz.scene}: mid pause`);
      add(`pause-s${pz.scene}-end`, pz.end - 0.35, `pause scene ${pz.scene}: 0.35 s before the cut (must not be frozen)`);
    }
    if (revealIdx >= 0) {
      const sc = timings.scenes[revealIdx];
      const d = Math.max(0.05, sc.end - sc.start);
      add(`reveal-mid`, sc.start + 0.55 * d, `reveal scene ${revealIdx}: reveal banner at 55% ("${story.scenes[revealIdx].reveal}")`);
    }
    add("last-second", dur - 1.0, "final second of the film");

    const seen = new Map();
    plan.forEach((p, idx) => {
      const name = `${String(idx).padStart(2, "0")}-${p.label}.png`;
      const abs = path.join(stillsDir, name);
      const r = run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-ss", String(p.t), "-i", finalRel, "-frames:v", "1", toPosix(path.relative(REPO_ROOT, abs))]);
      if (r.status !== 0 || !fs.existsSync(abs)) {
        fail(`stills: could not extract "${p.label}" at ${p.t}s: ${tailText(r.stderr)}`);
        return;
      }
      const item = { label: p.label, file: `${outRel}/stills/${name}`, t: p.t, note: p.note };
      stills.items.push(item);
      seen.set(p.label, item);
    });
    // pause motion: compare the start/end pause stills pixel by pixel
    for (const pz of pauseScenes) {
      const a = seen.get(`pause-s${pz.scene}-start`), b = seen.get(`pause-s${pz.scene}-end`);
      if (!a || !b) continue;
      const py = `
import json, sys
import numpy as np
from PIL import Image
a = np.asarray(Image.open(sys.argv[1]).convert("L"), dtype=np.float32)
b = np.asarray(Image.open(sys.argv[2]).convert("L"), dtype=np.float32)
d = np.abs(a - b)
print(json.dumps({"meanAbsDiff": round(float(d.mean()), 4), "changedPixelFraction": round(float((d > 2).mean()), 4)}))
`;
      const r = run(resolvePythonBin({ imaging: true }), ["-c", py, path.join(REPO_ROOT, a.file), path.join(REPO_ROOT, b.file)]);
      if (r.status !== 0) {
        fail(`stills: pause motion check failed: ${tailText(r.stderr)}`);
      } else {
        const st = JSON.parse(r.stdout.trim());
        const row = { scene: pz.scene, from: a.t, to: b.t, ...st };
        stills.pauseMotion.push(row);
        if (st.meanAbsDiff < 0.02 || st.changedPixelFraction < 0.005) {
          fail(`stills: pause scene ${pz.scene} looks frozen (mean abs diff ${st.meanAbsDiff}, changed pixels ${(st.changedPixelFraction * 100).toFixed(2)}%)`);
        }
      }
    }
    stills.passed = !issues.some((i) => i.startsWith("stills:"));
    fs.writeFileSync(path.join(outDirAbs, "stills.json"), JSON.stringify({ generatedAt: new Date().toISOString(), dir: stills.dir, items: stills.items, pauseMotion: stills.pauseMotion }, null, 2) + "\n", "utf8");
  }
  report.checks.stills = stills;

  // ---------------------------------------------------------------- 8. captions / answer secrecy / sync
  const sync = { passed: false, toleranceSec: 0.15, maxAbsErrorMs: null, rows: [], srtMatches: false, answerLeak: [] };
  {
    const srtCues = parseSrt(fs.readFileSync(path.join(outDirAbs, "captions.srt"), "utf8"));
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
      if (sc.silent) {
        if (scCues.length) fail(`sync: pause scene ${i} has ${scCues.length} caption cue(s); a pause is silent`);
        return;
      }
      const firstCue = scCues[0];
      const firstWord = sc.words && sc.words[0];
      if (!firstWord) { fail(`sync: scene ${i} has no words`); return; }
      if (!firstCue) { fail(`sync: scene ${i} has no caption cue`); return; }
      const errMs = Number(((firstCue.start - firstWord.start) * 1000).toFixed(1));
      maxAbs = Math.max(maxAbs, Math.abs(errMs));
      const row = {
        scene: i,
        title: sc.title,
        start: sc.start,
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
      for (const q of scCues) {
        if (q.lines.length < 1 || q.lines.length > 2) fail(`sync: scene ${i} cue ${q.index} has ${q.lines.length} lines (max 2)`);
        for (const line of q.lines) {
          const n = line.trim().split(/\s+/).filter(Boolean).length;
          if (n > 7) fail(`sync: scene ${i} cue ${q.index} line "${line}" has ${n} words (max 7)`);
        }
        if (q.start < sc.start - 0.002 || q.end > sc.end + 0.002 || q.end <= q.start) {
          fail(`sync: scene ${i} cue ${q.index} (${q.start}..${q.end}) lies outside its scene (${sc.start}..${sc.end})`);
        }
        for (const pz of pauseScenes) {
          if (q.start < pz.end && q.end > pz.start) fail(`sync: cue ${i}/${q.index} (${q.start}..${q.end}) overlaps the silent pause (${pz.start}..${pz.end})`);
        }
      }
    });
    sync.maxAbsErrorMs = Number(maxAbs.toFixed(1));

    if (story.format === "riddle") {
      if (typeof story.answer !== "string" || !story.answer.trim()) fail("answer: riddle has no answer field");
      else {
        const ansRaw = story.answer.trim().toLowerCase();
        const ans = ansRaw.replace(/^(a|an|the)\s+/, "") || ansRaw; // core word: "a shadow" -> "shadow"
        const revealStart = revealIdx >= 0 ? timings.scenes[revealIdx].start : timings.duration;
        for (const q of cues) {
          if (q.start >= revealStart - 1e-6) continue;
          const text = q.lines.join(" ").toLowerCase();
          if (text.includes(ans)) {
            sync.answerLeak.push({ scene: q.scene, cue: q.index, start: q.start, text: q.lines.join(" / ") });
            fail(`answer: caption "${q.lines.join(" / ")}" at ${q.start}s speaks the riddle answer "${story.answer}" before the reveal at ${revealStart}s`);
          }
        }
        // the answer must actually be revealed on screen at the end of the riddle
        const revealText = revealIdx >= 0 ? String(story.scenes[revealIdx].reveal || "").toLowerCase() : "";
        if (!revealText.includes(ans)) fail(`answer: the reveal text "${story.scenes[revealIdx] ? story.scenes[revealIdx].reveal : ""}" does not contain the answer "${story.answer}"`);
      }
    }
    sync.passed = !issues.some((i) => i.startsWith("sync:") || i.startsWith("answer:"));
  }
  report.checks.sync = sync;

  // ---------------------------------------------------------------- 9. page health (page errors + WebGL context loss)
  const page = { passed: false };
  {
    if (!renderInfo) {
      fail("page: render-info.json is missing; page errors and WebGL context loss were not recorded");
    } else {
      page.pageErrors = (renderInfo.pageErrors || []).length;
      page.consoleErrors = (renderInfo.consoleErrors || []).length;
      page.glWarnings = (renderInfo.glWarnings || []).length;
      page.contextLost = renderInfo.info ? Number(renderInfo.info.contextLost || 0) : null;
      page.glErrors = renderInfo.info ? (renderInfo.info.glErrors || []).length : null;
      page.glRenderer = renderInfo.info ? renderInfo.info.renderer : null;
      page.quality = renderInfo.info ? renderInfo.info.quality : null;
      page.consoleErrorSamples = (renderInfo.consoleErrors || []).slice(0, 5);
      page.pageErrorSamples = (renderInfo.pageErrors || []).slice(0, 5);
      if (page.pageErrors > 0) fail(`page: ${page.pageErrors} page error(s) during render: ${page.pageErrorSamples.join(" | ")}`);
      if (page.consoleErrors > 0) fail(`page: ${page.consoleErrors} console error(s) during render: ${page.consoleErrorSamples.join(" | ")}`);
      if (page.contextLost === null || page.contextLost > 0) fail(`page: WebGL context lost ${page.contextLost} time(s) during render (webglcontextlost)`);
      if (page.glErrors === null || page.glErrors > 0) fail(`page: page recorded ${page.glErrors} WebGL error(s)`);
      page.passed = !issues.some((i) => i.startsWith("page:"));
    }
  }
  report.checks.pageHealth = page;

  // ---------------------------------------------------------------- 10. timing + peak RSS
  const timing = { passed: false, peakRssKb: null, peakRssMb: null, peakRssGiB: null };
  {
    if (buildReport && buildReport.render) {
      timing.renderWallSeconds = buildReport.render.wallSeconds;
      timing.secondsPerFrame = buildReport.render.secondsPerFrame;
      timing.frames = buildReport.render.frames;
      timing.totalBuildWallSeconds = buildReport.timing ? buildReport.timing.totalWallSeconds : null;
    } else {
      fail("timing: build-report.json is missing render timing");
    }
    const timeLogAbs = path.join(outDirAbs, "time.log");
    if (!fs.existsSync(timeLogAbs)) {
      fail("timing: time.log is missing; peak RSS was not recorded (run the build under /usr/bin/time -v -o time.log)");
    } else {
      const txt = fs.readFileSync(timeLogAbs, "utf8");
      const m = /Maximum resident set size \(kbytes\):\s*(\d+)/.exec(txt);
      const e = /Elapsed \(wall clock\) time[^:]*:\s*([0-9:.]+)/.exec(txt);
      if (!m) fail(`timing: could not parse peak RSS from time.log: ${tailText(txt, 300)}`);
      else {
        timing.peakRssKb = Number(m[1]);
        timing.peakRssMb = Number((Number(m[1]) / 1024).toFixed(1));
        timing.peakRssGiB = Number((Number(m[1]) / 1024 / 1024).toFixed(2));
      }
      if (e) timing.timeLogElapsed = e[1];
      timing.timeLog = "time.log (/usr/bin/time -v)";
    }
    timing.passed = !issues.some((i) => i.startsWith("timing:"));
  }
  report.checks.timing = timing;

  report.passed = issues.length === 0;
  fs.writeFileSync(path.join(outDirAbs, "qc-report.json"), JSON.stringify(report, null, 2) + "\n", "utf8");

  console.log("================ STORY POST-RENDER GATE ================");
  console.log(`video: ${report.video} (${report.title}, ${report.format}, quality=${report.quality})`);
  console.log(`ffprobe: ${ff.passed ? "PASS" : "FAIL"}  ${ff.width}x${ff.height} ${ff.videoCodec}/${ff.audioCodec} ${ff.pixFmt} fps=${ff.fps} streams=${ff.videoStreams}v+${ff.audioStreams}a frames=${ff.nbFrames} video=${ff.videoDuration}s audio=${ff.audioDuration}s delta=${ff.durationDelta}s`);
  console.log(`volumedetect: ${vol.passed ? "PASS" : "FAIL"}  mean=${vol.meanDb} dB max=${vol.maxDb} dB (allowed -30..-12)`);
  console.log(`blackdetect: ${blk.passed ? "PASS" : "FAIL"}  segments=${blk.segments.length}`);
  console.log(`freezedetect: ${frz.passed ? "PASS" : "FAIL"}  segments=${frz.segments.length} (n=${frz.noise}, d=${frz.minDuration})`);
  console.log(`silence: ${sil.passed ? "PASS" : "FAIL"}  events=${JSON.stringify(sil.events)}`);
  for (const p of sil.pauseWindows) {
    console.log(`  pause scene ${p.scene}: requested ${p.requested}s | real silence ${p.silenceStart}s..${p.silenceEnd}s (${p.silenceDuration}s) covered=${p.covered}`);
  }
  console.log(`frames: ${frames.passed ? "PASS" : "FAIL"}  std=[${frames.rows.map((r) => r.grayStd).join(", ")}] diffs=[${frames.rows.map((r) => r.diffFromPrev).filter((d) => d !== null).join(", ")}]`);
  console.log(`stills: ${stills.passed ? "PASS" : "FAIL"}  count=${stills.items.length} dir=${stills.dir}`);
  for (const p of stills.pauseMotion) console.log(`  pause motion scene ${p.scene}: meanAbsDiff=${p.meanAbsDiff} changedPixels=${(p.changedPixelFraction * 100).toFixed(2)}% (${p.from}s -> ${p.to}s)`);
  console.log(`sync: ${sync.passed ? "PASS" : "FAIL"}  maxAbsError=${sync.maxAbsErrorMs} ms (tolerance ${sync.toleranceSec * 1000} ms) answerLeak=${sync.answerLeak.length}`);
  for (const row of sync.rows) {
    console.log(`  scene ${row.scene}: word "${row.firstWord}" @ ${row.firstWordStart}s | cue "${row.firstCueText}" @ ${row.firstCueStart}s | error ${row.errorMs} ms`);
  }
  console.log(`pageHealth: ${page.passed ? "PASS" : "FAIL"}  pageErrors=${page.pageErrors} consoleErrors=${page.consoleErrors} contextLost=${page.contextLost} glErrors=${page.glErrors} renderer=${page.glRenderer}`);
  console.log(`timing: ${timing.passed ? "PASS" : "FAIL"}  render=${timing.renderWallSeconds}s s/frame=${timing.secondsPerFrame} peakRSS=${timing.peakRssMb} MB (${timing.peakRssGiB} GiB) totalBuild=${timing.totalBuildWallSeconds}s`);
  if (issues.length) {
    console.log(`GATE FAILED (${issues.length} issue${issues.length === 1 ? "" : "s"}):`);
    for (const i of issues) console.log("  - " + i);
    process.exit(1);
  }
  console.log("GATE PASSED: all checks green");
}

try {
  main();
} catch (err) {
  console.error("GATE ERROR: " + (err && err.stack ? err.stack : err));
  process.exit(1);
}
