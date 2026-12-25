# Stage B self-critique log — riddle PoC ("The Silent Watcher")

Look: toy-3D, meadow-day, dot eyes, toggling mouth, no lip-sync. Render: 1080x1920, 30 fps, 622 frames.
Each round: render via `story.yml` (GitHub Actions only), download the artifact, inspect every still in `stills/`.

## Round 0 — run 51734660094 (first render)

Gate: **FAILED** on 3 issues (the build itself worked: TTS, timings, render, mix, mux, captions, stills).

| # | Defect seen in stills / QC | Fix |
|---|---|---|
| 1 | `freezedetect` found 6 frozen segments: 9.0–13.6 s (the 4 s silent hold) and 20.2 s–end (film tail). The hold camera drift (0.045 lateral) and idle breathing were below the 0.003 freeze noise floor, and the last second was nearly static. | Dedicated pause-scene hold drift in `computeCamera` (lateral pan 0.10→0.60 + slow push-in 0.85 + small arc, monotonic in scene time); always-on camera drift increased (0.16 lateral pan + dolly 0.35) so the film tail never settles; idle arm/head/torso motion slightly amplified. |
| 2 | `silence` reported trailing silence 19.09–20.76 s (1.67 s) as unexpected: the gate compared against `lastScene.end` without allowing the per-scene tail + AAC padding after the last word. | Gate now allows trailing silence that starts at/after the last spoken word of the last scene (`lastWordEnd - 0.15`) and lasts ≤ 3.5 s. Pause-window gate unchanged. |
| 3 | One console error during render: `Failed to load resource: 404` (browser `favicon.ico` probe). | Added `<link rel="icon" href="data:,">` to `templates/story3d/index.html`; renderer also ignores only favicon 404 probes in its console-error collector. |
| 4 | (visual) Raised arm in `point` (sky) showed a visible gap at the shoulder — upper arm capsule pivoted outside the torso silhouette. | Shoulder moved inside torso (`SHOULDER_X` 0.37→0.285) and a shoulder ball added at each joint so the capsule roots into the torso at every rotation. |
| 5 | (visual) Front-facing `point` left/right swung the whole actor sideways (rotating the body to face the target) and the arm pointed at the camera instead of across the screen. | Pointing never rotates the root; pose family chosen from the actor's facing: profile = camera-side arm reaches forward/up; front side-point = arm on that side lifts sideways in the screen plane + head yaws toward the target; front up/sky = right arm lifts beside the head, head looks up. |
| 6 | (visual) Mouth sphere sat slightly proud of the face in the profile walk shot (read as a knob from the side). | Mouth pulled 0.027 into the face and slightly smaller; still attached in profile. |

## Round 1 — run 51736498168 (after fixes; commit 79a3dbd)

Gate: **PASSED** (high and low), 0 issues. Artifacts downloaded and all 16 stills inspected.
Release: `story3d-riddle-night-watcher-high-r2-a1` (story3d-riddle-night-watcher-high.mp4).

| Check | Result |
|---|---|
| ffprobe | 1080x1920, h264 / aac, yuv420p, 30/30 fps, 622 frames, 1 video + 1 audio stream; video 20.733 s, audio 20.740 s, Δ 0.007 s |
| audio level | mean −19.5 dB, max −1.5 dB |
| blackdetect | 0 segments |
| freezedetect | 0 segments (n=0.003, d=0.5) — pause and tail no longer freeze |
| silence | 4 events; pause window 9.868–13.868 covered by 8.667–14.078 (5.411 s, leads 1.201 s, tail 0.21 s); trailing 19.093–20.757 allowed; sentence gaps 1.398 s / 0.949 s inside spoken scenes (same as the explainer pipeline) |
| pause motion | frames 10.218 s → 13.518 s: meanAbsDiff 10.41, 20.3 % of pixels changed |
| frame diversity | 8 frames, gray std 37.9–45.3, pairwise diffs 12.6–18.8 |
| A/V sync | max abs error 0 ms over 3 spoken scenes; answer leak 0 |
| page health | pageErrors 0, consoleErrors 0, contextLost 0, glErrors 0 |
| perf | render 347.06 s (0.558 s/frame), total build 362.21 s, peak RSS 584 MB (vs 206.72 s in round 0 — runner variance; still far under the 250 min limit) |

Visual inspection (all 16 stills):

- Character anchors on the ground: feet touch the dirt patch, soft contact shadow under both boots in every shot; no floating feet, no sliding visible at the sampled walk frame (03 walk-mid shows one leg forward, one back, hips over the planted foot).
- Limbs attached: shoulder balls close the gap in `06 jump-apex` and `07/10/14 point` raises; elbows/knees read as capsule joints by design (toy look).
- Pointing reads correctly: in profile the camera-side arm reaches forward; facing front, the arm lifts in the screen plane; the reveal `point sky` lifts the right arm beside the head while the head tips up — no detached arm, no self-intersection through the head.
- Character size in wide shot: ~37 % of frame height (feet ~y=1310, hair top ~y=600) — well above the 15 % floor.
- Lighting: sun-lit right sides, soft PCF shadows falling left/back on the ground, specular rim on the hair and boots; no flat unlit patches; no z-fighting or flicker visible in stills; props sit on the terrain (tree trunk meets ground, bush casts shadow, rock half-buried in grass, flower stems rooted).
- Text placement: captions sit in the lower safe band over open grass; reveal banner "A SHADOW" at the top over sky — never over the face. Progress bar and scene pill legible.
- Pause hold: camera visibly pans/pushes (11 → 12 → 13 show the background shifting and the actor growing), so the silent hold is a live shot, not a freeze frame.
- Remaining nits (accepted, not defects): the character's dark mouth is most readable front-on and reads as a small dot in strict profile; the reveal banner slightly overlaps the sun disc; elbows have a visible capsule seam under the toy aesthetic.

Verdict after round 1: **acceptable** for Stage B (toy look, unattached nothing, no gate issues). No further self-critique round needed; the 4-round budget is untouched from here (1 fix round used).
