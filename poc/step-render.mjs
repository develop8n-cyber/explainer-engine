#!/usr/bin/env node
// POC step 2: run the stock upstream build-film for one style at 9:16 / 30 fps and time it.
// Command: node core/build-film.mjs <style> --aspect 9:16 --fps 30 --out out/film.mp4
//
// Usage: node poc/step-render.mjs <style>
import fs from "node:fs";
import path from "node:path";
import { ROOT, OUT, NODE, log, writeJson, run, ensureDir, exists, parseJsonLoose, readTail } from "./lib.mjs";

const style = process.argv[2];
if (!style) {
  console.error("Usage: node poc/step-render.mjs <style>");
  process.exit(2);
}

const LOGS = path.join(OUT, "logs");
ensureDir(LOGS);
ensureDir(path.join(OUT, "state"));
const STATE_FILE = path.join(OUT, "state", "render.json");
const mp4 = path.join(OUT, "film.mp4");
const outArg = "out/film.mp4";
const logFile = path.join(LOGS, "build-film.log");
for (const f of [mp4, path.join(OUT, "film.srt"), logFile]) fs.rmSync(f, { force: true });

const limitSec = Number(process.env.RENDER_TIMEOUT_SEC || "2400");
const round = (x, n = 3) => Number(Number(x).toFixed(n));
const state = {
  step: "render",
  ok: false,
  style,
  job: process.env.POC_JOB || "",
  extraChromeArgs: process.env.EXTRA_CHROME_ARGS || "",
  command: `node core/build-film.mjs ${style} --aspect 9:16 --fps 30 --out ${outArg}`,
  startedAt: new Date().toISOString(),
  logFile,
};

const filmArgs = ["core/build-film.mjs", style, "--aspect", "9:16", "--fps", "30", "--out", outArg];
let cmd = NODE;
let args = filmArgs;
if (process.platform !== "win32") {
  // Hard cap so a very slow software-WebGL render cannot sit until the job timeout.
  cmd = "timeout";
  args = ["-k", "10", String(limitSec), NODE, ...filmArgs];
  state.command = `timeout ${limitSec} ${state.command}`;
}

log(`render start: ${state.command} (EXTRA_CHROME_ARGS="${state.extraChromeArgs}")`);
const t0 = Date.now();
const res = run(cmd, args, { timeoutMs: (limitSec + 45) * 1000, logFile });
const wallSeconds = round((Date.now() - t0) / 1000, 2);
state.wallSeconds = wallSeconds;
state.rc = res.status;
state.signal = res.signal;
if (res.errText) state.spawnError = res.errText;
log(`build-film finished: rc=${res.status} wall=${wallSeconds}s`);

const fail = (error) => {
  state.ok = false;
  state.error = error;
  state.logTail = readTail(logFile, 30, 3000);
  writeJson(STATE_FILE, state);
  console.error("::error::Render step failed: " + error.split("\n")[0]);
  if (state.logTail) console.error("----- build-film.log (tail) -----\n" + state.logTail);
  process.exit(1);
};

if (!exists(mp4)) {
  const full = (() => {
    try {
      return fs.readFileSync(logFile, "utf8");
    } catch {
      return "";
    }
  })();
  let why = `build-film exited ${res.status} and produced no MP4`;
  if (res.status === 124 || res.status === 137) why = `build-film was killed after ${limitSec}s timeout (no MP4)`;
  else if (res.error && res.error.code === "ETIMEDOUT") why = `build-film did not finish within ${limitSec + 45}s (no MP4)`;
  else if (/Readcheck QA failed/.test(full)) {
    const m = /Readcheck QA failed[\s\S]{0,1500}/.exec(full);
    why = `upstream readcheck QA failed inside build-film: ${(m ? m[0] : "").split("\n").slice(0, 14).join("\n")}`;
  } else if (res.status === 127 || (res.error && res.error.code === "ENOENT")) {
    why = `could not start build-film: ${res.errText}`;
  }
  fail(why);
}

// ---------- measure the MP4 ----------
const probe = run("ffprobe", [
  "-v",
  "error",
  "-show_entries",
  "format=duration,size,bit_rate:stream=index,codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,nb_frames,pix_fmt,channels,sample_rate,duration",
  "-of",
  "json",
  mp4,
]);
const info = parseJsonLoose(probe.stdout);
if (!info) fail(`ffprobe could not read out/film.mp4: ${(probe.stderr || probe.errText || "").slice(-300)}`);
const streams = info.streams || [];
const video = streams.find((s) => s.codec_type === "video") || null;
const audio = streams.find((s) => s.codec_type === "audio") || null;
state.mp4Duration = info.format ? Number(info.format.duration) : null;
state.sizeBytes = info.format ? Number(info.format.size) : fs.statSync(mp4).size;
state.video = video;
state.audio = audio;

let frames = video && video.nb_frames && /^\d+$/.test(String(video.nb_frames)) ? Number(video.nb_frames) : 0;
if (!frames) {
  const counted = run("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-count_frames",
    "-show_entries",
    "stream=nb_read_frames",
    "-of",
    "default=noprint_wrappers=1:nokey=1",
    mp4,
  ]);
  const n = Number(String(counted.stdout).trim());
  if (Number.isFinite(n) && n > 0) frames = n;
}
if (!frames && state.mp4Duration) frames = Math.round(state.mp4Duration * 30);
state.frames = frames;
state.sPerFrame = frames > 0 ? round(wallSeconds / frames, 4) : null;

if (res.status !== 0) {
  state.error = `build-film printed an MP4 but exited with code ${res.status}`;
  state.logTail = readTail(logFile, 30, 3000);
  writeJson(STATE_FILE, state);
  console.error("::error::" + state.error);
  process.exit(1);
}

state.ok = true;
writeJson(STATE_FILE, state);
log(
  `render ok: wall=${wallSeconds}s frames=${frames} s/frame=${state.sPerFrame} mp4Duration=${state.mp4Duration}s size=${(state.sizeBytes / 1048576).toFixed(2)}MB`
);
