#!/usr/bin/env node
/**
 * tools/story-render.mjs
 *
 * Deterministic frame-by-frame headless renderer for templates/story3d.
 * Cloned from core/render/render-video.mjs (which is left untouched) with one
 * addition: page errors, console errors and WebGL context loss are collected
 * during the render and fail the render instead of producing black frames.
 *
 * Usage (normally called by tools/build-story.mjs):
 *   node tools/story-render.mjs --target "templates/story3d/index.html?scene=...&timings=...&quality=high" \
 *        --duration 30 --out out/x/video-silent.mp4 [--fps 30]
 */

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { startStaticServer, REPO_ROOT, isDirectCliRun } from "../core/render/server.mjs";
import { launchHeadlessBrowser, resolveTargetUrl } from "../core/render/browser.mjs";

export async function renderStory({
  target,
  fps = 30,
  duration,
  outMp4,
  aspect = "9:16",
  browserInstance = null,
}) {
  const resolved = resolveTargetUrl(target, "", REPO_ROOT);
  const srv = await startStaticServer({ rootDir: REPO_ROOT, extraMount: resolved.extraMount });
  const ownBrowser = !browserInstance;
  const browser = browserInstance || (await launchHeadlessBrowser());

  const normAspect = aspect === "16:9" ? "16:9" : "9:16";
  const W = normAspect === "9:16" ? 1080 : 1920;
  const H = normAspect === "9:16" ? 1920 : 1080;
  const totalDur = Number(duration);
  const totalFrames = Math.max(1, Math.round(totalDur * fps));
  const pageErrors = [];
  const consoleErrors = [];
  const warnings = [];

  try {
    const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on("pageerror", (err) => pageErrors.push(String(err && err.stack ? err.stack : err)));
    page.on("console", (msg) => {
      const text = msg.text();
      const url = (msg.location() && msg.location().url) || "";
      if (msg.type() === "error") {
        // the browser's automatic favicon probe is not a page error
        if (/\/favicon\.ico$/.test(url) && /404|Failed to load resource/i.test(text)) return;
        consoleErrors.push(url ? `${text} @ ${url}` : text);
      } else if (msg.type() === "warning" && /webgl|context|shader/i.test(text)) warnings.push(text);
    });
    page.on("crash", () => pageErrors.push("page crashed"));

    const extraQ = resolved.extraQuery ? `&${resolved.extraQuery}` : "";
    const fullUrl = `${srv.baseUrl}${resolved.urlPath}?aspect=${encodeURIComponent(normAspect)}&capture=1${extraQ}`;
    await page.goto(fullUrl, { waitUntil: "networkidle", timeout: 30000 });
    await page.waitForFunction(() => window.READY === true && typeof window.seekTo === "function", null, { timeout: 20000 });

    const loadError = await page.evaluate(() => window.__STORY_LOAD_ERROR__ || null);
    if (loadError) throw new Error(`story page failed to load: ${loadError}`);

    const readState = () => page.evaluate(() => ({
      errors: Array.isArray(window.__STORY_ERRORS__) ? window.__STORY_ERRORS__.slice() : [],
      lost: Number(window.__STORY_CONTEXT_LOST__ || 0),
    }));
    const first = await readState();
    if (first.errors.length) throw new Error(`story page reported errors before render: ${first.errors.join(" | ")}`);
    if (first.lost > 0) throw new Error("WebGL context was lost before the render started");

    const absOut = path.resolve(outMp4);
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    const ffArgs = [
      "-y", "-f", "image2pipe", "-vcodec", "mjpeg", "-framerate", String(fps), "-i", "-",
      "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p",
      "-movflags", "+faststart", absOut,
    ];

    const t0 = Date.now();
    let lastProgress = 0;
    await new Promise((resolve, reject) => {
      const ff = spawn("ffmpeg", ffArgs, { stdio: ["pipe", "ignore", "pipe"] });
      let errLog = "";
      let aborted = false;
      ff.stderr.on("data", (d) => { errLog += d.toString(); });
      ff.on("error", reject);
      ff.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`FFmpeg exited with code ${code}: ${errLog.slice(-600)}`));
      });

      (async () => {
        try {
          for (let f = 0; f < totalFrames; f++) {
            const t = f / fps;
            await page.evaluate((sec) => window.seekTo(sec), t);
            const buf = await page.screenshot({ type: "jpeg", quality: 92 });
            const st = await readState();
            if (st.lost > 0) throw new Error(`WebGL context lost at frame ${f} (t=${t.toFixed(3)}s)`);
            if (st.errors.length) throw new Error(`story page error at frame ${f} (t=${t.toFixed(3)}s): ${st.errors.join(" | ")}`);
            if (!ff.stdin.write(buf)) {
              await new Promise((r) => ff.stdin.once("drain", r));
            }
            if (f - lastProgress >= 90) {
              lastProgress = f;
              const el = (Date.now() - t0) / 1000;
              console.log(`  [story-render] frame ${f}/${totalFrames} t=${t.toFixed(1)}s elapsed=${el.toFixed(0)}s (${(el / Math.max(1, f)).toFixed(3)} s/frame)`);
            }
          }
          ff.stdin.end();
        } catch (e) {
          aborted = true;
          ff.kill("SIGKILL");
          reject(e);
        }
      })();
      void aborted;
    });
    const wallSeconds = (Date.now() - t0) / 1000;

    const finalState = await readState();
    const info = await page.evaluate(() => (typeof window.__STORY_INFO__ === "function" ? window.__STORY_INFO__() : null));
    const meta = await page.evaluate(() => ({
      duration: window.DUR || null,
      title: (window.__STORY_SCENE__ && window.__STORY_SCENE__.title) || "",
      quality: window.__STORY_QUALITY__ || null,
    }));

    await context.close();
    if (finalState.errors.length) throw new Error(`story page reported errors during render: ${finalState.errors.join(" | ")}`);
    if (finalState.lost > 0) throw new Error("WebGL context was lost during the render");
    return {
      meta,
      aspect: normAspect,
      fps,
      frames: totalFrames,
      totalDur,
      wallSeconds,
      secondsPerFrame: wallSeconds / totalFrames,
      info,
      pageErrors,
      consoleErrors,
      glWarnings: warnings,
      outMp4: absOut,
    };
  } finally {
    if (ownBrowser) await browser.close();
    await srv.close();
  }
}

// CLI
if (isDirectCliRun(import.meta.url)) {
  const args = process.argv.slice(2);
  const getOpt = (flag, def = null) => {
    const i = args.indexOf(flag);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
  };
  const target = getOpt("--target");
  const out = getOpt("--out");
  const duration = Number(getOpt("--duration"));
  if (!target || !out || !(duration > 0)) {
    console.error("Usage: node tools/story-render.mjs --target <url> --duration <sec> --out <file.mp4> [--fps 30]");
    process.exit(2);
  }
  renderStory({ target, outMp4: out, duration, fps: Number(getOpt("--fps", "30")) })
    .then((res) => console.log(JSON.stringify({ ok: true, ...res })))
    .catch((err) => {
      console.error("STORY RENDER FAILED: " + (err && err.stack ? err.stack : err));
      process.exit(1);
    });
}
