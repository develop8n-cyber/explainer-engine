#!/usr/bin/env node
/**
 * tools/build-explainer.mjs
 *
 * scene.json -> validate -> edge-tts per scene -> timings.json -> silent render
 * (upstream core/render/render-video.mjs, computed duration) -> mix_master.py
 * (voice offset 0, low ducked BGM, loudnorm -14) -> final.mp4 + captions.srt.
 *
 * Voice first: scene i starts at sum_{j<i}(audioDuration_j + 0.35), lasts its
 * own edge-tts audio duration, and the film ends 0.8 s after the last scene.
 * The video is rendered silent (audioPath null) and the master mix is muxed
 * here WITHOUT -shortest, so nothing is truncated to the shorter stream.
 *
 * Usage: node tools/build-explainer.mjs <scene.json> [--out out/<name>]
 * Exit 0 on success; 1 with the exact failing command/error otherwise.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { validateScene } from "./validate-scene.mjs";
import { REPO_ROOT, resolvePythonBin } from "../core/render/server.mjs";
import { renderExplainer } from "../core/render/render-video.mjs";

const FPS = 30;
const SCENE_GAP = 0.35;
const TAIL = 0.8;
const BGM_STYLE = "editorial_pulse";
const BGM_GAIN = 0.16;
const WIDTH = 1080;
const HEIGHT = 1920;

const LOG = [];
function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  LOG.push(line);
  console.log(line);
}
const r3 = (x) => Number(Number(x).toFixed(3));
const pad2 = (n) => String(n).padStart(2, "0");
const toPosix = (p) => p.split(path.sep).join("/");

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024, ...opts });
  return {
    status: res.status,
    signal: res.signal,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    error: res.error ? res.error.message : null,
  };
}

function tailText(s, n = 1800) {
  const t = String(s || "").trim();
  return t.length > n ? "..." + t.slice(-n) : t;
}

// ------------------------------------------------------------ words + caption cues
function alignWords(narration, boundaryWords) {
  const tokens = narration.trim().split(/\s+/).filter(Boolean);
  const out = [];
  const strip = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
  const sameWords = tokens.length === boundaryWords.length &&
    tokens.every((tok, i) => strip(tok) === strip(boundaryWords[i].text));
  if (sameWords) {
    tokens.forEach((tok, i) => out.push({ text: tok, start: boundaryWords[i].start, end: boundaryWords[i].end }));
    return out;
  }
  // Fallback: attach punctuation from narration by searching each boundary word in order.
  log(`  note: edge-tts boundary words (${boundaryWords.length}) do not line up 1:1 with narration tokens (${tokens.length}); aligning by text match`);
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
  let cursor = 0;
  for (const bw of boundaryWords) {
    const needle = norm(bw.text);
    let display = bw.text;
    if (needle) {
      const rest = narration.slice(cursor);
      const lead = /^\s+/.exec(rest);
      const skip = lead ? lead[0].length : 0;
      const m = new RegExp(needle.split("").join("[^A-Za-z0-9]*"), "i").exec(rest.slice(skip));
      if (m) {
        const startIdx = cursor + skip + m.index;
        let endIdx = startIdx + m[0].length;
        while (endIdx < narration.length && /[.,!?;:'")\]]/.test(narration[endIdx])) endIdx++;
        const show = narration.slice(startIdx, endIdx);
        if (show) display = show;
        cursor = endIdx;
      }
    }
    out.push({ text: display, start: bw.start, end: bw.end });
  }
  return out;
}

// 2-line phrase captions (max 7 words per line, max 14 words per cue), built
// from the spoken word boundaries. Cue start = start of its first spoken word.
function groupCues(words, sceneEnd) {
  const sentences = [];
  let cur = [];
  for (const w of words) {
    cur.push(w);
    if (/[.!?]["')]?$/.test(w.text)) { sentences.push(cur); cur = []; }
  }
  if (cur.length) sentences.push(cur);

  const chunks = [];
  const addSentence = (sent) => {
    let rest = sent.slice();
    while (rest.length > 12) {
      const maxCut = Math.min(11, rest.length - 5);
      let cut = maxCut, comma = -1;
      for (let k = maxCut; k >= 2; k--) {
        if (/[,;:\-]$/.test(rest[k - 1].text)) { comma = k; break; }
      }
      if (comma > 0) cut = comma;
      chunks.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    if (!rest.length) return;
    if (rest.length >= 8) {
      let comma = -1, bestScore = 1e9;
      for (let k = 4; k <= Math.min(7, rest.length - 4); k++) {
        if (/[,;:\-]$/.test(rest[k - 1].text)) {
          const score = Math.abs(k - rest.length / 2);
          if (score < bestScore) { bestScore = score; comma = k; }
        }
      }
      if (comma > 0) { chunks.push(rest.slice(0, comma)); chunks.push(rest.slice(comma)); return; }
    }
    chunks.push(rest);
  };
  for (const s of sentences) addSentence(s);

  const cues = chunks.map((chunk) => {
    const n = chunk.length;
    let lines;
    if (n <= 7) {
      lines = [chunk.map((w) => w.text).join(" ")];
    } else {
      let best = n - 7, bestScore = 1e9;
      for (let k = Math.max(1, n - 7); k <= Math.min(7, n - 1); k++) {
        let score = Math.abs(k - n / 2);
        if (/[,;:\-]$/.test(chunk[k - 1].text)) score -= 0.9;
        if (score < bestScore - 1e-9) { bestScore = score; best = k; }
      }
      lines = [chunk.slice(0, best).map((w) => w.text).join(" "), chunk.slice(best).map((w) => w.text).join(" ")];
    }
    return { lines, start: chunk[0].start, end: 0, words: chunk };
  });
  return cues.map((q, i) => ({
    index: i,
    lines: q.lines,
    start: r3(q.start),
    end: r3(i + 1 < cues.length ? cues[i + 1].start : Math.min(sceneEnd, q.words[q.words.length - 1].end + 0.35)),
  }));
}

function formatSrtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)},${String(r).padStart(3, "0")}`;
}

function buildSrt(cues) {
  return cues.map((q, i) => `${i + 1}\n${formatSrtTime(q.start)} --> ${formatSrtTime(q.end)}\n${q.lines.join("\n")}\n`).join("\n");
}

// ------------------------------------------------------------ TTS per scene
function synthesizeScene(py, narration, voice, ttsDir, i) {
  const stem = `scene-${pad2(i)}`;
  const txtAbs = path.join(ttsDir, `${stem}.txt`);
  const wavAbs = path.join(ttsDir, `${stem}.wav`);
  const jsonAbs = path.join(ttsDir, `${stem}.json`);
  fs.writeFileSync(txtAbs, narration + "\n", "utf8");
  const wavRel = toPosix(path.relative(REPO_ROOT, wavAbs));
  const jsonRel = toPosix(path.relative(REPO_ROOT, jsonAbs));
  let lastErr = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = run(py, [
      "core/audio/tts_align.py",
      "--text", narration,
      "--voice", voice,
      "--lang", "en",
      "--out-wav", wavRel,
      "--out-json", jsonRel,
    ], { timeout: 180000 });
    if (r.status !== 0 || r.error) {
      lastErr = `tts_align.py exited ${r.status}${r.error ? " (" + r.error + ")" : ""}\nstdout: ${tailText(r.stdout)}\nstderr: ${tailText(r.stderr)}`;
      log(`  scene ${i} TTS attempt ${attempt} failed: ${lastErr}`);
      continue;
    }
    let payload = null;
    try {
      payload = JSON.parse(fs.readFileSync(jsonAbs, "utf8"));
    } catch (e) {
      lastErr = `could not read ${jsonRel}: ${e.message}`;
      log(`  scene ${i} TTS attempt ${attempt}: ${lastErr}`);
      continue;
    }
    if (payload.engine !== "edge-tts") {
      lastErr = `TTS engine for scene ${i} is "${payload.engine}", not "edge-tts". edge-tts must succeed; offline fallback is not allowed. (tts_align output: ${tailText(r.stdout, 400)})`;
      log(`  scene ${i} TTS attempt ${attempt}: ${lastErr}`);
      continue;
    }
    if (!Array.isArray(payload.words) || payload.words.length === 0) {
      lastErr = `edge-tts returned no word boundaries for scene ${i} (${jsonRel}).`;
      log(`  scene ${i} TTS attempt ${attempt}: ${lastErr}`);
      continue;
    }
    if (!(payload.duration > 0.3)) {
      lastErr = `edge-tts audio for scene ${i} is too short (${payload.duration}s).`;
      log(`  scene ${i} TTS attempt ${attempt}: ${lastErr}`);
      continue;
    }
    return { payload, wavRel, jsonRel };
  }
  throw new Error(`TTS failed for scene ${i}: ${lastErr}`);
}

// ------------------------------------------------------------ main
async function main() {
  process.chdir(REPO_ROOT);
  const args = process.argv.slice(2);
  const flags = args.filter((a) => a.startsWith("--"));
  const positional = args.filter((a) => !a.startsWith("--"));
  if (!positional.length) {
    console.error("Usage: node tools/build-explainer.mjs <scene.json> [--out out/<name>]");
    process.exit(2);
  }
  const sceneFileArg = positional[0];
  const sceneAbs = path.resolve(REPO_ROOT, sceneFileArg);
  if (!fs.existsSync(sceneAbs)) throw new Error(`Scene file not found: ${sceneFileArg}`);
  const baseName = path.basename(sceneFileArg).replace(/\.json$/i, "").replace(/[^a-zA-Z0-9_-]/g, "-");
  const outFlagIdx = args.indexOf("--out");
  const outDirAbs = outFlagIdx >= 0 && args[outFlagIdx + 1]
    ? path.resolve(REPO_ROOT, args[outFlagIdx + 1])
    : path.join(REPO_ROOT, "out", baseName);
  const outRel = toPosix(path.relative(REPO_ROOT, outDirAbs));
  const tStart = Date.now();

  fs.mkdirSync(outDirAbs, { recursive: true });
  const ttsDir = path.join(outDirAbs, "tts");
  fs.mkdirSync(ttsDir, { recursive: true });

  // 1. validate
  const scene = JSON.parse(fs.readFileSync(sceneAbs, "utf8"));
  const errors = validateScene(scene);
  if (errors.length) {
    for (const e of errors) console.error(`- ${e.pointer}: ${e.message}`);
    throw new Error(`scene validation failed with ${errors.length} error(s)`);
  }
  log(`validated ${sceneFileArg}: "${scene.title}" (${scene.scenes.length} scenes, voice ${scene.voice})`);
  fs.copyFileSync(sceneAbs, path.join(outDirAbs, "scene.json"));

  // 2. TTS per scene
  const py = resolvePythonBin();
  log(`python: ${py}`);
  const ttsResults = [];
  scene.scenes.forEach((sc, i) => {
    const t0 = Date.now();
    const { payload, wavRel, jsonRel } = synthesizeScene(py, sc.narration, scene.voice, ttsDir, i);
    const dt = (Date.now() - t0) / 1000;
    ttsResults.push({ index: i, engine: payload.engine, voice: payload.voice, duration: payload.duration, words: payload.words, wordCount: payload.words.length, wavRel, jsonRel });
    log(`TTS scene ${i}: engine=${payload.engine} voice=${payload.voice} duration=${payload.duration}s words=${payload.words.length} (${dt.toFixed(1)}s)`);
  });

  // 3. timeline (voice first)
  const scenes = [];
  const cues = [];
  let cursor = 0;
  scene.scenes.forEach((sc, i) => {
    const tts = ttsResults[i];
    const start = r3(cursor);
    const end = r3(start + tts.duration);
    const absWords = alignWords(sc.narration, tts.words).map((w) => ({
      text: w.text,
      start: r3(start + w.start),
      end: r3(start + w.end),
    }));
    const scCues = groupCues(absWords, end).map((q) => ({ scene: i, ...q }));
    if (!scCues.length) throw new Error(`scene ${i}: no caption cues were produced`);
    if (Math.abs(scCues[0].start - absWords[0].start) > 0.001) {
      throw new Error(`scene ${i}: first caption cue starts at ${scCues[0].start} but the first word starts at ${absWords[0].start}`);
    }
    scenes.push({
      index: i,
      title: sc.title,
      narration: sc.narration,
      audioDuration: r3(tts.duration),
      start,
      end,
      gapAfter: i === scene.scenes.length - 1 ? TAIL : SCENE_GAP,
      audioFile: tts.wavRel,
      ttsJson: tts.jsonRel,
      firstWordStart: absWords[0].start,
      lastWordEnd: absWords[absWords.length - 1].end,
      words: absWords,
      cues: scCues,
    });
    cues.push(...scCues);
    cursor = end + (i === scene.scenes.length - 1 ? TAIL : SCENE_GAP);
  });
  const duration = r3(cursor);
  for (const q of cues) {
    if (q.lines.length < 1 || q.lines.length > 2) throw new Error(`cue ${q.scene}/${q.index}: ${q.lines.length} lines (max 2)`);
    for (const line of q.lines) {
      const n = line.trim().split(/\s+/).filter(Boolean).length;
      if (n > 7) throw new Error(`cue ${q.scene}/${q.index}: line "${line}" has ${n} words (max 7)`);
    }
  }
  const timings = {
    version: 1,
    title: scene.title,
    voice: scene.voice,
    fps: FPS,
    width: WIDTH,
    height: HEIGHT,
    sceneGap: SCENE_GAP,
    tail: TAIL,
    duration,
    voiceTrackDuration: r3(duration - 0.6),
    scenes,
    cues,
  };
  const timingsAbs = path.join(outDirAbs, "timings.json");
  fs.writeFileSync(timingsAbs, JSON.stringify(timings, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(outDirAbs, "captions.srt"), buildSrt(cues), "utf8");
  log(`timeline: ${scenes.length} scenes, duration=${duration}s, frames=${Math.round(duration * FPS)}, cues=${cues.length}`);
  for (const s of scenes) log(`  scene ${s.index}: ${s.start}s -> ${s.end}s (audio ${s.audioDuration}s) "${s.title}" cues=${s.cues.length}`);

  // 4. assemble + silence-check the voice track
  const voiceWavAbs = path.join(outDirAbs, "voice.wav");
  const voiceWavRel = toPosix(path.relative(REPO_ROOT, voiceWavAbs));
  const voiceReportAbs = path.join(outDirAbs, "voice-report.json");
  {
    const r = run(py, ["tools/assemble_voice.py", "--timings", toPosix(path.relative(REPO_ROOT, timingsAbs)), "--out", voiceWavRel, "--report", toPosix(path.relative(REPO_ROOT, voiceReportAbs))]);
    if (r.status !== 0) throw new Error(`assemble_voice.py failed (exit ${r.status}):\n${tailText(r.stderr)}\n${tailText(r.stdout)}`);
    log(`voice track assembled: ${voiceWavRel} (${tailText(r.stdout, 500)})`);
  }

  // 5. render silent video (upstream renderExplainer; audioPath null -> no -shortest mux inside)
  const videoSilentAbs = path.join(outDirAbs, "video-silent.mp4");
  const target = `templates/explainer2d/index.html?scene=${outRel}/scene.json&timings=${outRel}/timings.json`;
  const frames = Math.max(1, Math.round(duration * FPS));
  log(`render start: target=${target} duration=${duration}s frames=${frames}`);
  const tRender = Date.now();
  const res = await renderExplainer({
    target,
    aspect: "9:16",
    fps: FPS,
    duration,
    outMp4: videoSilentAbs,
    audioPath: null,
  });
  const renderWall = (Date.now() - tRender) / 1000;
  const secPerFrame = renderWall / frames;
  log(`render done: ${renderWall.toFixed(1)}s wall, ${frames} frames, ${secPerFrame.toFixed(4)} s/frame, meta=${JSON.stringify(res.meta)}`);

  // 6. master mix (voice offset 0, low ducked BGM, loudnorm -14)
  const masterAbs = path.join(outDirAbs, "master.wav");
  const masterRel = toPosix(path.relative(REPO_ROOT, masterAbs));
  let mixRes = null;
  {
    const r = run(py, [
      "core/audio/mix_master.py",
      "--duration", String(duration),
      "--bgm", BGM_STYLE,
      "--bgm-gain", String(BGM_GAIN),
      "--voice", voiceWavRel,
      "--voice-offset", "0",
      "--out", masterRel,
    ], { timeout: 300000 });
    if (r.status !== 0) throw new Error(`mix_master.py failed (exit ${r.status}):\n${tailText(r.stderr)}\n${tailText(r.stdout)}`);
    const lines = r.stdout.trim().split(/\r?\n/);
    try {
      mixRes = JSON.parse(lines[lines.length - 1]);
    } catch {
      throw new Error(`mix_master.py output was not JSON: ${tailText(r.stdout, 600)}`);
    }
    if (!mixRes.ok) throw new Error(`mix_master.py reported not ok: ${JSON.stringify(mixRes)}`);
    if (Math.abs(Number(mixRes.duration) - duration) > 0.05) {
      throw new Error(`master mix duration ${mixRes.duration}s drifted from the voice-first timeline (${duration}s)`);
    }
    log(`mixed master: ${JSON.stringify(mixRes)}`);
  }

  // 7. mux + normalise the video to standard limited-range yuv420p (NO -shortest)
  // Upstream render-video.mjs encodes from a JPEG pipe, so its H.264 stream comes
  // out as full-range yuvj420p. We re-encode the picture here to plain yuv420p
  // (tv range) so every player shows the same colours; audio is never truncated.
  const finalAbs = path.join(outDirAbs, "final.mp4");
  const finalRel = toPosix(path.relative(REPO_ROOT, finalAbs));
  const MUX_VF = "scale=in_range=pc:out_range=tv,format=yuv420p";
  {
    const tMux = Date.now();
    const r = run("ffmpeg", [
      "-y",
      "-i", toPosix(path.relative(REPO_ROOT, videoSilentAbs)),
      "-i", masterRel,
      "-map", "0:v:0",
      "-map", "1:a:0",
      "-vf", MUX_VF,
      "-c:v", "libx264",
      "-preset", "fast",
      "-crf", "18",
      "-pix_fmt", "yuv420p",
      "-color_range", "tv",
      "-c:a", "aac",
      "-b:a", "192k",
      "-ar", "48000",
      "-movflags", "+faststart",
      finalRel,
    ], { timeout: 300000 });
    if (r.status !== 0) throw new Error(`ffmpeg mux failed (exit ${r.status}):\n${tailText(r.stderr)}`);
    log(`muxed ${finalRel} (yuv420p tv-range re-encode + aac, ${((Date.now() - tMux) / 1000).toFixed(1)}s)`);
  }

  // 8. build report
  const report = {
    ok: true,
    name: baseName,
    sceneFile: sceneFileArg,
    outDir: outRel,
    title: scene.title,
    voice: scene.voice,
    fps: FPS,
    width: WIDTH,
    height: HEIGHT,
    duration,
    frames,
    sceneGap: SCENE_GAP,
    tail: TAIL,
    tts: ttsResults.map(({ index, engine, voice, duration: d, wordCount, wavRel, jsonRel }) => ({ index, engine, voice, duration: d, words: wordCount, audioFile: wavRel, ttsJson: jsonRel })),
    timeline: scenes.map((s) => ({ index: s.index, title: s.title, start: s.start, end: s.end, audioDuration: s.audioDuration, cues: s.cues.length })),
    render: { wallSeconds: Number(renderWall.toFixed(2)), frames, secondsPerFrame: Number(secPerFrame.toFixed(4)), meta: res.meta },
    mix: mixRes,
    bgm: { style: BGM_STYLE, gain: BGM_GAIN, voiceOffset: 0, duckDb: -9, loudnorm: "I=-14:TP=-1.5:LRA=11" },
    mux: { shortest: false, copyVideo: false, videoFilter: MUX_VF, videoCodec: "libx264 crf 18 yuv420p tv", audioCodec: "aac", audioBitrate: "192k" },
    timing: { totalWallSeconds: Number(((Date.now() - tStart) / 1000).toFixed(2)) },
    finishedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(outDirAbs, "build-report.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(outDirAbs, "build.log"), LOG.join("\n") + "\n", "utf8");
  console.log(`BUILD OK: ${finalRel} (${duration}s, ${frames} frames, ${renderWall.toFixed(1)}s render)`);
}

main().catch((err) => {
  log(`BUILD FAILED: ${err && err.stack ? err.stack : err}`);
  try {
    const args = process.argv.slice(2);
    const positional = args.filter((a) => !a.startsWith("--"));
    const baseName = path.basename(positional[0] || "build").replace(/\.json$/i, "").replace(/[^a-zA-Z0-9_-]/g, "-");
    const outFlagIdx = args.indexOf("--out");
    const outDirAbs = outFlagIdx >= 0 && args[outFlagIdx + 1] ? path.resolve(REPO_ROOT, args[outFlagIdx + 1]) : path.join(REPO_ROOT, "out", baseName);
    fs.mkdirSync(outDirAbs, { recursive: true });
    fs.writeFileSync(path.join(outDirAbs, "build.log"), LOG.join("\n") + "\n", "utf8");
  } catch { /* best effort */ }
  console.error("BUILD FAILED: " + (err && err.message ? err.message : String(err)));
  process.exit(1);
});
