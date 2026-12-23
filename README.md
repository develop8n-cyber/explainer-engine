# explainer-engine

Phase 1 proof-of-concept lab: can fully code-generated explainer videos be rendered reliably on
GitHub-hosted CPU-only runners (no GPU, no paid services, no AI video/image generators)?

This repo is based on [doorlessai/explainer-video](https://github.com/doorlessai/explainer-video)
(MIT, Copyright (c) 2026 Crazy Mei). `core/`, `styles/`, `package.json`, `package-lock.json` and
`LICENSE` are copied from it. Upstream `docs/`, `skills/`, upstream `README.md` and the upstream
plugin metadata are intentionally not included.

## The only engine change

`core/render/browser.mjs` appends extra Chrome flags from the environment variable
`EXTRA_CHROME_ARGS` (space-separated, default empty) to the headless launch arguments. Nothing else
in `core/` or `styles/` was modified.

## POC harness (`poc/`, not part of the engine)

- `poc/step-tts.mjs` - reads a style's own built-in narration from `window.EXPLAINER_META`, runs
  `core/audio/tts_align.py` with `--out-wav --out-json --out-srt`, and fails unless the printed
  engine is `edge-tts` and `out/tts.wav` is not silent.
- `poc/step-render.mjs` - times the stock `node core/build-film.mjs <style> --aspect 9:16 --fps 30`
  command and records wall seconds, total frames and seconds per frame.
- `poc/qc.mjs` - quality gate: ffprobe (1080x1920, h264, 30 fps, one AAC stream, container duration
  within 0.15 s of the audio), `volumedetect` mean between -30 and -12 dB, `blackdetect` (d=0.2,
  pix_th=0.10) zero segments, 8 evenly spaced PNG frames with Pillow grayscale std >= 8 and not
  identical, and upstream `readcheck` passed at 9:16.
- `poc/summarize.mjs` - writes the result row into `$GITHUB_STEP_SUMMARY`.

## Workflow

`.github/workflows/poc.yml` (`workflow_dispatch`, `permissions: contents: write`) runs a 3-job
matrix on `ubuntu-latest`:

| Job | Style | Chrome flags |
|---|---|---|
| A | `system-arch-iso` | stock |
| B | `3d-globe-network` | stock |
| C | `3d-globe-network` | `EXTRA_CHROME_ARGS="--enable-unsafe-swiftshader --use-angle=swiftshader"` |

Each job installs ffmpeg + fonts-inter, Node 22, Python 3.12, `edge-tts numpy scipy pillow`,
runs `npm ci`, locates `google-chrome`/`chromium` into `CHROME_PATH`, runs the three timed steps,
always uploads `out/` as artifact `poc-<job>-<run>-<attempt>` (MP4, captions.json, QC report,
8 PNG frames, logs) and always appends its row to the run summary. Any failed step fails the job.

```bash
gh workflow run poc.yml -R develop8n-cyber/explainer-engine
```

## License

MIT - see `LICENSE` (Copyright (c) 2026 Crazy Mei), kept verbatim. `edge-tts` is an unofficial
client for Microsoft's online read-aloud service.
