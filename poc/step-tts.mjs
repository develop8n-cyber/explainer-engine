#!/usr/bin/env node
// POC step 1: read the style's own built-in narration, synthesize it with the repo's
// core/audio/tts_align.py (edge-tts), and FAIL unless the printed engine is "edge-tts"
// and the produced WAV is not silent.
//
// Usage: node poc/step-tts.mjs <style>
import fs from "node:fs";
import path from "node:path";
import { ROOT, OUT, PYTHON, log, writeJson, readJson, run, ensureDir, exists, tail, lastJsonLine, parseJsonLoose } from "./lib.mjs";
import { startStaticServer, REPO_ROOT } from "../core/render/server.mjs";
import { launchHeadlessBrowser, resolveTargetUrl } from "../core/render/browser.mjs";

const style = process.argv[2];
if (!style) {
  console.error("Usage: node poc/step-tts.mjs <style>");
  process.exit(2);
}

const LOGS = path.join(OUT, "logs");
ensureDir(LOGS);
ensureDir(path.join(OUT, "state"));
const STATE_FILE = path.join(OUT, "state", "tts.json");
const t0 = Date.now();
const state = {
  step: "tts",
  ok: false,
  style,
  job: process.env.POC_JOB || "",
  extraChromeArgs: process.env.EXTRA_CHROME_ARGS || "",
  startedAt: new Date().toISOString(),
};
const round = (x, n = 3) => Number(Number(x).toFixed(n));
const finish = (ok, error) => {
  state.ok = ok;
  state.seconds = round((Date.now() - t0) / 1000, 2);
  if (error) state.error = error;
  writeJson(STATE_FILE, state);
  if (!ok) console.error("::error::TTS step failed: " + error);
  process.exit(ok ? 0 : 1);
};

// ---------- 1. read window.EXPLAINER_META from the style demo (narration, duration, captions) ----------
const consoleLines = [];
let meta = null;
try {
  const resolved = resolveTargetUrl(style, "", REPO_ROOT);
  const srv = await startStaticServer({ rootDir: REPO_ROOT, extraMount: resolved.extraMount });
  const browser = await launchHeadlessBrowser();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1080, height: 1920 } });
    const page = await ctx.newPage();
    page.on("console", (m) => consoleLines.push(`[console.${m.type()}] ${m.text()}`));
    page.on("pageerror", (e) => consoleLines.push(`[pageerror] ${e.message}`));
    await page.goto(`${srv.baseUrl}${resolved.urlPath}?aspect=9%3A16&capture=1`, {
      waitUntil: "networkidle",
      timeout: 60000,
    });
    await page.waitForFunction(() => window.READY === true, null, { timeout: 30000 });
    const raw = await page.evaluate(() => {
      const m = window.EXPLAINER_META || {};
      return {
        id: m.id || "",
        title: m.title || "",
        duration: window.DUR || m.duration || 0,
        fps: m.fps || 0,
        bgm: m.bgm || "",
        narration: m.narration || "",
        chapters: m.chapters || [],
        captions: m.captions || [],
        events: m.events || [],
        url: location.href,
        userAgent: navigator.userAgent,
      };
    });
    meta = raw;
    await ctx.close();
  } finally {
    await browser.close();
    await srv.close();
  }
} catch (e) {
  fs.writeFileSync(path.join(LOGS, "page-console.log"), consoleLines.join("\n") + "\n", "utf8");
  finish(false, `could not load style "${style}" in headless Chrome to read its built-in narration: ${e.message || e}`);
}
fs.writeFileSync(path.join(LOGS, "page-console.log"), consoleLines.join("\n") + "\n", "utf8");
writeJson(path.join(OUT, "meta.json"), meta);

const narration = String(meta.narration || "").trim();
log(`style=${style} title=${JSON.stringify(meta.title)} duration=${meta.duration}s bgm=${meta.bgm} narrationWords=${narration ? narration.split(/\s+/).length : 0}`);
state.meta = {
  id: meta.id,
  title: meta.title,
  duration: meta.duration,
  fps: meta.fps,
  bgm: meta.bgm,
  narrationWords: narration ? narration.split(/\s+/).length : 0,
  sceneSlots: (meta.chapters || []).map((c) => ({ title: c.title, start: c.start, end: c.end })),
};
if (!narration) finish(false, `style "${style}" exposes no built-in narration in window.EXPLAINER_META.narration`);
fs.writeFileSync(path.join(OUT, "narration.txt"), narration + "\n", "utf8");

// ---------- 2. run the repo's tts_align.py ----------
const wav = path.join(OUT, "tts.wav");
const capJson = path.join(OUT, "captions.json");
const srt = path.join(OUT, "tts.srt");
for (const f of [wav, capJson, srt]) fs.rmSync(f, { force: true });
const ttsLog = path.join(LOGS, "tts_align.log");
const t1 = Date.now();
const tts = run(
  PYTHON,
  [
    path.join(ROOT, "core", "audio", "tts_align.py"),
    "--text",
    narration,
    "--lang",
    "en",
    "--rate",
    "+0%",
    "--out-wav",
    wav,
    "--out-json",
    capJson,
    "--out-srt",
    srt,
  ],
  { timeoutMs: 300000, logFile: ttsLog }
);
state.ttsSeconds = round((Date.now() - t1) / 1000, 2);

const printed = lastJsonLine(tts.stdout);
const payload = exists(capJson) ? parseJsonLoose(fs.readFileSync(capJson, "utf8")) : null;
state.enginePrinted = printed && printed.engine ? printed.engine : null;
state.enginePayload = payload && payload.engine ? payload.engine : null;
state.captionsJson = exists(capJson);
state.ttsRc = tts.status;
if (tts.error) state.ttsError = tts.errText;

if (tts.status !== 0 || !printed || !payload) {
  finish(
    false,
    `tts_align.py failed (rc=${tts.status}${tts.errText ? ", " + tts.errText : ""}). Log tail:\n${tail(tts.stderr || tts.stdout, 12)}`
  );
}

const words = Array.isArray(payload.words) ? payload.words : [];
state.ttsDuration = Number(payload.duration || 0);
state.words = words.length;
state.cues = Array.isArray(payload.cues) ? payload.cues.length : 0;
writeJson(path.join(OUT, "word-timings.json"), { engine: payload.engine, voice: payload.voice, duration: payload.duration, words });

// ---------- 3. WAV sanity: exists, duration, not silent ----------
let wavInfo = null;
if (exists(wav)) {
  const p = run("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration,size:stream=codec_name,sample_rate,channels",
    "-of",
    "json",
    wav,
  ]);
  wavInfo = parseJsonLoose(p.stdout);
  const v = run("ffmpeg", ["-hide_banner", "-nostats", "-i", wav, "-af", "volumedetect", "-f", "null", "-"]);
  const mv = /mean_volume:\s*(-?[\d.]+|-?inf) dB/.exec(v.stderr);
  const xv = /max_volume:\s*(-?[\d.]+|-?inf) dB/.exec(v.stderr);
  state.wavMeanDb = mv ? (mv[1] === "-inf" ? -999 : Number(mv[1])) : null;
  state.wavMaxDb = xv ? (xv[1] === "-inf" ? -999 : Number(xv[1])) : null;
  state.wavDuration = wavInfo && wavInfo.format ? Number(wavInfo.format.duration) : null;
  state.wavSizeBytes = wavInfo && wavInfo.format ? Number(wavInfo.format.size) : 0;
  state.wavStream = wavInfo && wavInfo.streams && wavInfo.streams[0] ? wavInfo.streams[0] : null;
}

// ---------- 4. gate ----------
const failures = [];
if (state.enginePrinted !== "edge-tts") failures.push(`printed engine is "${state.enginePrinted}" (must be "edge-tts")`);
if (state.enginePayload !== "edge-tts") failures.push(`captions.json engine is "${state.enginePayload}" (must be "edge-tts")`);
if (!exists(wav)) failures.push("tts.wav was not created");
if (words.length < 10) failures.push(`only ${words.length} word boundaries returned (need >= 10 for a real narration)`);
const meanOk = state.wavMeanDb !== null && state.wavMeanDb > -45;
const peakOk = state.wavMaxDb !== null && state.wavMaxDb > -25;
state.wavNotSilent = Boolean(meanOk && peakOk);
if (exists(wav) && !state.wavNotSilent) {
  failures.push(`tts.wav looks silent (mean_volume=${state.wavMeanDb} dB, max_volume=${state.wavMaxDb} dB)`);
}
if (exists(wav) && !(state.wavDuration > 5)) failures.push(`tts.wav duration is ${state.wavDuration}s`);

log(
  `tts: printedEngine=${state.enginePrinted} payloadEngine=${state.enginePayload} voice=${payload.voice} duration=${payload.duration}s words=${words.length} wavMean=${state.wavMeanDb}dB wavMax=${state.wavMaxDb}dB notSilent=${state.wavNotSilent} ttsSeconds=${state.ttsSeconds}`
);
if (failures.length) finish(false, failures.join("; "));
finish(true);
