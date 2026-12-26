#!/usr/bin/env node
/**
 * tools/build-story.mjs
 *
 * story.json -> validate -> edge-tts per spoken scene (per-scene / per-speaker
 * voice + rate) -> voice-first timings.json -> silent render of templates/story3d
 * (tools/story-render.mjs, captures page errors + WebGL context loss) -> voice-only
 * master via core/audio/mix_master.py (--bgm none, loudnorm -14) -> final.mp4.
 *
 * Timing (same rule as tools/build-explainer.mjs):
 *   spoken scene i starts at sum_{j<i}(sceneDuration_j + gapAfter_j), lasts its own
 *   edge-tts audio duration, followed by a 0.35 s gap (0.8 s tail after the last scene).
 *   A pause scene ("pause": N seconds) lasts exactly N seconds, has no audio and no gap.
 *   The pause is therefore real digital silence of at least N seconds in the master.
 *
 * New files only: this builder calls the existing, unchanged core/audio/tts_align.py,
 * tools/assemble_voice.py and core/audio/mix_master.py.
 *
 * Usage: node tools/build-story.mjs <story.json> [--out out/<name>] [--quality high|low]
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { validateStory } from "./validate-story.mjs";
import { REPO_ROOT, resolvePythonBin } from "../core/render/server.mjs";
import { renderStory } from "./story-render.mjs";

const FPS = 30;
const SCENE_GAP = 0.35;
const TAIL = 0.8;
const WIDTH = 1080;
const HEIGHT = 1920;
const MUX_VF = "scale=in_range=pc:out_range=tv,format=yuv420p";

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
// (identical algorithm to tools/build-explainer.mjs so captions behave the same)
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

// ------------------------------------------------------------ voice resolution
export function resolveSceneVoice(story, scene) {
  const cast = new Map((story.cast || []).map((c) => [c.id, c]));
  let voice = scene.voice;
  let rate = scene.rate;
  if (scene.speaker && cast.has(scene.speaker)) {
    const m = cast.get(scene.speaker);
    if (!voice && m.voice) voice = m.voice;
    if (!rate && m.rate) rate = m.rate;
  }
  return { voice: voice || story.voice, rate: rate || story.rate || "+0%" };
}

// ------------------------------------------------------------ TTS per spoken scene
function synthesizeScene(py, narration, voice, rate, ttsDir, i) {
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
      // "--rate=value" (not two args): argparse would read a negative rate such as "-5%" as an option
      `--rate=${rate}`,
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
  const positional = args.filter((a) => !a.startsWith("--"));
  if (!positional.length) {
    console.error("Usage: node tools/build-story.mjs <story.json> [--out out/<name>] [--quality high|low]");
    process.exit(2);
  }
  const storyFileArg = positional[0];
  const storyAbs = path.resolve(REPO_ROOT, storyFileArg);
  if (!fs.existsSync(storyAbs)) throw new Error(`Story file not found: ${storyFileArg}`);
  const baseName = path.basename(storyFileArg).replace(/\.json$/i, "").replace(/[^a-zA-Z0-9_-]/g, "-");
  const flagVal = (name) => {
    const i = args.indexOf(name);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
  };
  const story = JSON.parse(fs.readFileSync(storyAbs, "utf8"));
  const qualityFlag = (flagVal("--quality") || "").toLowerCase();
  const quality = qualityFlag === "low" || qualityFlag === "high" ? qualityFlag : (story.quality === "low" ? "low" : "high");
  const outDirAbs = flagVal("--out")
    ? path.resolve(REPO_ROOT, flagVal("--out"))
    : path.join(REPO_ROOT, "out", quality === "low" ? `${baseName}-low` : baseName);
  const outRel = toPosix(path.relative(REPO_ROOT, outDirAbs));
  const tStart = Date.now();

  fs.mkdirSync(outDirAbs, { recursive: true });
  const ttsDir = path.join(outDirAbs, "tts");
  fs.mkdirSync(ttsDir, { recursive: true });

  // 1. validate
  const errors = validateStory(story);
  if (errors.length) {
    for (const e of errors) console.error(`- ${e.pointer}: ${e.message}`);
    throw new Error(`story validation failed with ${errors.length} error(s)`);
  }
  log(`validated ${storyFileArg}: "${story.title}" (${story.format}, ${story.scenes.length} scenes, voice ${story.voice}, quality ${quality})`);
  fs.copyFileSync(storyAbs, path.join(outDirAbs, "story.json"));

  // 2. TTS per spoken scene (pause scenes are silent and skipped)
  const py = resolvePythonBin();
  log(`python: ${py}`);
  const ttsResults = [];
  story.scenes.forEach((sc, i) => {
    if (sc.pause) {
      ttsResults.push(null);
      log(`scene ${i}: silent pause ${sc.pause}s (no TTS)`);
      return;
    }
    const { voice, rate } = resolveSceneVoice(story, sc);
    const t0 = Date.now();
    const { payload, wavRel, jsonRel } = synthesizeScene(py, sc.narration, voice, rate, ttsDir, i);
    const dt = (Date.now() - t0) / 1000;
    ttsResults.push({ index: i, engine: payload.engine, voice: payload.voice, rate, duration: payload.duration, words: payload.words, wordCount: payload.words.length, wavRel, jsonRel });
    log(`TTS scene ${i}: engine=${payload.engine} voice=${payload.voice} rate=${rate} duration=${payload.duration}s words=${payload.words.length} (${dt.toFixed(1)}s)`);
  });

  // 3. timeline (voice first; pause scenes hold exactly their stated length)
  const scenes = [];
  const cues = [];
  const pauses = [];
  let cursor = 0;
  story.scenes.forEach((sc, i) => {
    const isLast = i === story.scenes.length - 1;
    const start = r3(cursor);
    if (sc.pause) {
      const dur = Number(sc.pause);
      const end = r3(start + dur);
      scenes.push({
        index: i,
        title: sc.title,
        silent: true,
        pause: dur,
        look: sc.look,
        shot: sc.shot,
        start,
        end,
        gapAfter: isLast ? TAIL : 0,
        audioDuration: dur,
        audioFile: null,
        ttsJson: null,
        words: [],
        cues: [],
      });
      pauses.push({ scene: i, start, end, duration: dur, requested: dur });
      cursor = end + (isLast ? TAIL : 0);
      log(`  scene ${i}: ${start}s -> ${end}s (SILENT PAUSE ${dur}s) "${sc.title}"`);
      return;
    }
    const tts = ttsResults[i];
    const end = r3(start + tts.duration);
    const gapAfter = isLast ? TAIL : SCENE_GAP;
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
      look: sc.look,
      shot: sc.shot,
      voice: tts.voice,
      rate: tts.rate,
      audioDuration: r3(tts.duration),
      start,
      end,
      gapAfter,
      audioFile: tts.wavRel,
      ttsJson: tts.jsonRel,
      firstWordStart: absWords[0].start,
      lastWordEnd: absWords[absWords.length - 1].end,
      words: absWords,
      cues: scCues,
    });
    cues.push(...scCues);
    cursor = end + gapAfter;
  });
  const duration = r3(cursor);
  for (const q of cues) {
    if (q.lines.length < 1 || q.lines.length > 2) throw new Error(`cue ${q.scene}/${q.index}: ${q.lines.length} lines (max 2)`);
    for (const line of q.lines) {
      const n = line.trim().split(/\s+/).filter(Boolean).length;
      if (n > 7) throw new Error(`cue ${q.scene}/${q.index}: line "${line}" has ${n} words (max 7)`);
    }
  }
  for (const pz of pauses) {
    for (const q of cues) {
      if (q.start < pz.end && q.end > pz.start) throw new Error(`cue ${q.scene}/${q.index} overlaps the silent pause (${pz.start}..${pz.end})`);
    }
  }
  const timings = {
    version: 1,
    title: story.title,
    format: story.format,
    voice: story.voice,
    quality,
    fps: FPS,
    width: WIDTH,
    height: HEIGHT,
    sceneGap: SCENE_GAP,
    tail: TAIL,
    duration,
    voiceTrackDuration: r3(duration - 0.6),
    scenes,
    pauses,
    cues,
  };
  const timingsAbs = path.join(outDirAbs, "timings.json");
  fs.writeFileSync(timingsAbs, JSON.stringify(timings, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(outDirAbs, "captions.srt"), buildSrt(cues), "utf8");
  fs.writeFileSync(path.join(outDirAbs, "voice-timings.json"), JSON.stringify({
    duration,
    scenes: scenes.filter((s) => !s.silent).map((s) => ({ index: s.index, start: s.start, audioFile: s.audioFile })),
  }, null, 2) + "\n", "utf8");
  log(`timeline: ${scenes.length} scenes, duration=${duration}s, frames=${Math.round(duration * FPS)}, cues=${cues.length}, pauses=${pauses.length}`);
  for (const s of scenes) {
    if (!s.silent) log(`  scene ${s.index}: ${s.start}s -> ${s.end}s (audio ${s.audioDuration}s) "${s.title}" cues=${s.cues.length}`);
  }

  // 4. assemble + silence-check the voice track (spoken scenes only)
  const voiceWavAbs = path.join(outDirAbs, "voice.wav");
  const voiceWavRel = toPosix(path.relative(REPO_ROOT, voiceWavAbs));
  const voiceReportAbs = path.join(outDirAbs, "voice-report.json");
  {
    const r = run(py, ["tools/assemble_voice.py", "--timings", toPosix(path.relative(REPO_ROOT, path.join(outDirAbs, "voice-timings.json"))), "--out", voiceWavRel, "--report", toPosix(path.relative(REPO_ROOT, voiceReportAbs))]);
    if (r.status !== 0) throw new Error(`assemble_voice.py failed (exit ${r.status}):\n${tailText(r.stderr)}\n${tailText(r.stdout)}`);
    log(`voice track assembled: ${voiceWavRel} (${tailText(r.stdout, 600)})`);
  }

  // 5. render silent video (story renderer captures page errors + WebGL context loss)
  const videoSilentAbs = path.join(outDirAbs, "video-silent.mp4");
  const target = `templates/story3d/index.html?scene=${outRel}/story.json&timings=${outRel}/timings.json&quality=${quality}`;
  const frames = Math.max(1, Math.round(duration * FPS));
  log(`render start: target=${target} duration=${duration}s frames=${frames} quality=${quality}`);
  const tRender = Date.now();
  const res = await renderStory({ target, fps: FPS, duration, outMp4: videoSilentAbs });
  const renderWall = (Date.now() - tRender) / 1000;
  const secPerFrame = renderWall / frames;
  log(`render done: ${renderWall.toFixed(1)}s wall, ${frames} frames, ${secPerFrame.toFixed(4)} s/frame, pageErrors=${res.pageErrors.length}, consoleErrors=${res.consoleErrors.length}, contextLost=${res.info ? res.info.contextLost : "?"}`);
  if (res.pageErrors.length) throw new Error(`page errors during render: ${res.pageErrors.slice(0, 3).join(" | ")}`);
  if (res.info && res.info.contextLost > 0) throw new Error(`WebGL context lost ${res.info.contextLost} time(s) during render`);
  fs.writeFileSync(path.join(outDirAbs, "render-info.json"), JSON.stringify(res, null, 2) + "\n", "utf8");

  // 6. voice-only master (bgm none -> the pause is true silence; loudnorm -14 runs inside mix_master.py)
  const masterAbs = path.join(outDirAbs, "master.wav");
  const masterRel = toPosix(path.relative(REPO_ROOT, masterAbs));
  let mixRes = null;
  {
    const r = run(py, [
      "core/audio/mix_master.py",
      "--duration", String(duration),
      "--bgm", "none",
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

  // 7. mux + normalise to limited-range yuv420p (NO -shortest)
  const finalAbs = path.join(outDirAbs, "final.mp4");
  const finalRel = toPosix(path.relative(REPO_ROOT, finalAbs));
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
    storyFile: storyFileArg,
    outDir: outRel,
    title: story.title,
    format: story.format,
    voice: story.voice,
    quality,
    fps: FPS,
    width: WIDTH,
    height: HEIGHT,
    duration,
    frames,
    sceneGap: SCENE_GAP,
    tail: TAIL,
    tts: ttsResults.map((t, i) => (t ? { index: i, engine: t.engine, voice: t.voice, rate: t.rate, duration: t.duration, words: t.wordCount, audioFile: t.wavRel, ttsJson: t.jsonRel } : { index: i, silent: true, pause: story.scenes[i].pause })),
    timeline: scenes.map((s) => ({ index: s.index, title: s.title, start: s.start, end: s.end, audioDuration: s.audioDuration, silent: !!s.silent, pause: s.pause || null, cues: s.cues.length })),
    pauses,
    render: {
      wallSeconds: Number(renderWall.toFixed(2)),
      frames,
      secondsPerFrame: Number(secPerFrame.toFixed(4)),
      meta: res.meta,
      info: res.info,
      pageErrors: res.pageErrors,
      consoleErrors: res.consoleErrors,
      glWarnings: res.glWarnings,
    },
    mix: mixRes,
    bgm: { style: "none", voiceOffset: 0, loudnorm: "I=-14:TP=-1.5:LRA=11" },
    mux: { shortest: false, copyVideo: false, videoFilter: MUX_VF, videoCodec: "libx264 crf 18 yuv420p tv", audioCodec: "aac", audioBitrate: "192k" },
    timing: { totalWallSeconds: Number(((Date.now() - tStart) / 1000).toFixed(2)) },
    finishedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(outDirAbs, "build-report.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(outDirAbs, "build.log"), LOG.join("\n") + "\n", "utf8");
  console.log(`BUILD OK: ${finalRel} (${duration}s, ${frames} frames, quality=${quality}, ${renderWall.toFixed(1)}s render)`);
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
