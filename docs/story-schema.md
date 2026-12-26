# Story3D (toy 3D story / riddle) — schema and pipeline

New, self-contained pipeline for 9:16 (1080x1920, 30 fps) toy-3D stories and riddles.
It does not touch `templates/explainer2d`, `styles/` or `tools/build-explainer.mjs`.

| File | Purpose |
| --- | --- |
| `templates/story3d/index.html` | Page: ExplainerStage + `createStoryStage`; loads `?scene=&timings=&quality=`. |
| `templates/story3d/schema.json` | JSON Schema (draft-07) for the story JSON. |
| `core/runtime/story-kit.js` | Three.js kit: 3 looks, 4 toy kinds, 10 props, IK legs, 8 actions, 5 camera shots, 2D overlay, reveal banner. |
| `tools/validate-story.mjs` | Validator with semantic rules, forbid-list and answer secrecy. `node tools/validate-story.mjs <story.json> [--json]`. |
| `tools/write-story.mjs` | LLM writer: topic + format -> story JSON, validated, exact validator errors retried up to 4 times. |
| `tools/story-render.mjs` | Headless renderer (cloned from `core/render/render-video.mjs`); fails on page errors / WebGL context loss. |
| `tools/build-story.mjs` | validate -> edge-tts per spoken scene -> timings -> render -> voice-only master -> final.mp4. |
| `tools/story-gate.mjs` | Post-render gate (ffprobe, volume, black, freeze, pause silence, frames, stills, sync, page health, RSS). |
| `tools/story-compare.mjs` | High vs low quality comparison of the same story. |
| `tools/story-validator-tests.mjs` | Validator tests: both good examples + 3 broken JSON files + Stage C vocabulary checks. |
| `tests/mock-llm.mjs` | Mock-LLM test for `tools/write-scene.mjs` (2D explainer writer). |
| `tests/mock-llm-story.mjs` | Mock-LLM test for `tools/write-story.mjs`: 429 -> invalid story -> valid fable, retries + error feedback. |
| `tests/story-bad-*.json` | Deliberately broken inputs (unknown keys, bad references, broken rules). |
| `examples/riddle-night-watcher.json` | Riddle example: 4 scenes, 4 s silent pause, reveal at the end. |
| `examples/fable-snow-key.json` | Stage C fable example: 6 scenes, fox + owl + bird, both new looks, all 5 shots, all 8 actions, all 10 props. |
| `.github/workflows/story.yml` | CI: validate, optional LLM writer, build, gate, optional low-quality comparison, release asset, artifact. |

## Run

GitHub Actions -> `story3d` -> Run workflow:

- `topic`: optional. When set, `tools/write-story.mjs` asks the LLM (secrets `LLM_API_KEY`, `LLM_MODEL`,
  `LLM_BASE_URL`) for a new story about this topic and builds that instead of `story_file`.
- `format`: `riddle` (default) or `fable` — used by the writer.
- `voice`: optional default voice override for the written story (one of the 48 verified voices).
- `story_file`: story JSON to build when `topic` is empty (default `examples/riddle-night-watcher.json`).
- `quality`: `high` (default), `low`, or `both` (renders the same story at high and low for comparison).

Local: `node tools/validate-story.mjs examples/fable-snow-key.json` (validation only; nothing renders locally).

## Story JSON

```jsonc
{
  "version": 1,
  "format": "riddle",            // "riddle" | "fable"
  "title": "The Silent Watcher",
  "answer": "a shadow",          // riddles only; never spoken or shown before the reveal
  "voice": "en-GB-RyanNeural",   // one of the 48 voices verified by .github/workflows/voices.yml
  "rate": "+0%",                 // optional: -10% | -5% | +0% | +5% | +10%
  "quality": "high",             // optional default; the workflow input overrides it
  "cast": [
    { "id": "mira", "kind": "person", "color": "teal", "scale": 1.0,
      "voice": "en-US-JennyNeural", "rate": "+0%" }   // voice/rate optional per cast member
  ],
  "scenes": [
    {
      "title": "The Meadow Walk",   // top-left chip, max 40 chars
      "look": "meadow-day",
      "shot": "push_in",            // "wide" | "push_in" | "close" | "orbit" | "follow"
      "narration": "...",           // plain ASCII English; required unless "pause" is set
      "voice": "...", "rate": "+5%", // optional per-scene override
      "speaker": "mira",            // optional cast id -> uses that member's voice/rate
      "actors": [{ "id": "mira", "x": -0.6, "z": 0, "facing": "right" }],
      "props": [{ "type": "tree", "x": 2.4, "z": -2.8, "scale": 1.0 }],
      "actions": [{ "actor": "mira", "action": "walk_to", "at": 0.12, "dur": 0.72, "x": 0.4 }]
    },
    { "title": "Hold Still", "look": "meadow-day", "shot": "wide", "pause": 4, "actors": [...], "props": [...] },
    { "title": "The Answer", "look": "meadow-day", "shot": "push_in", "reveal": "A SHADOW", "narration": "...", "actors": [...] }
  ]
}
```

### Timing and action fractions

- `at` and `dur` are fractions of the scene's own duration (0..1); `at + dur <= 1`.
- An action that runs to the end of the scene (`at + dur >= 1`) stays held until the cut.
- `pause` is in seconds (2..10) and only valid on a scene without narration, actions or reveal.
- A riddle has exactly one pause scene and exactly one reveal, in the last spoken scene.
- An actor has to be listed in the scene's `actors[]`; action `actor` references that id.

### Stage C vocabulary (validator enforces these enums)

- `kind`: `person`, `fox`, `owl`, `bird` — same toy rig (dot eyes, blinking, toggling mouth, 2-link leg
  IK), so every action works for every kind. Built-in size: bird 0.74x, owl 0.9x of the cast `scale`.
- `color`: red, orange, gold, yellow, green, teal, blue, purple, pink, brown, grey, white, black
- `look`: `meadow-day` (bright meadow), `forest-night` (dark blue night, stars, moon, pines, fireflies),
  `snow-dawn` (pale pink-blue dawn, snow, frosted pines)
- `shot`:
  - `wide` — full stage, actor `|x| <= 1.2`, pointer limits 0.85 (side) / 1.05 (up/sky)
  - `push_in` — slow zoom toward the actors, `|x| <= 0.9`, pointer limits 0.6 / 0.8
  - `close` — tight portrait, at most 2 actors, every actor in the scene needs cast `scale <= 1.1`,
    `|x| <= 0.4`; no `fall`; left/right pointing only for cast `scale <= 0.95`, up/sky pointing
    within `|x| <= 0.24` at scale 1
  - `orbit` — camera arcs around the stage centre, `|x| <= 0.85`; pointing within `|x| <= 0.39`
    (left/right) or `0.67` (up/sky) at scale 1
  - `follow` — camera tracks the single actor in the scene as it walks, `|x| <= 1.1`, exactly one actor
    (the camera is centred on it, so a second actor would leave the frame)
- `facing`: `front`, `left`, `right`
- `prop`: `tree`, `bush`, `rock`, `sign`, `field`, `chest`, `key`, `lantern`, `door`, `hat`
  (lantern carries a warm point light; pines in `forest-night` / `snow-dawn`, snow in `snow-dawn`)
- `action` and its keys:
  - `walk_to` : `x` (destination; obeys the shot's actor limit), optional `at`, `dur` — 2-link IK legs
  - `point`   : `dir` = `left` | `right` | `up` | `sky`, optional `at`, `dur`
  - `jump`    : optional `height` (0.2..1.2 world units), `at`, `dur`
  - `appear`  : optional `at`, `dur` — pops up from zero scale with an overshoot
  - `turn`    : optional `to` = `front` | `left` | `right`, `at`, `dur` — smooth in-place turn
  - `fall`    : optional `dir` = `left` | `right` (default `right`), `at`, `dur` — topples sideways and stays down
  - `vanish`  : optional `at`, `dur` — shrinks, spins and lifts away, then is hidden
  - `grow`    : optional `scale` (1.1..2.2, default 1.5), `at`, `dur` — grows with an overshoot
- `rate`: `-10%`, `-5%`, `+0%`, `+5%`, `+10%`

### Placement limits

- actors: `x` in -1.2..1.2 (per shot, see above), `z` in -0.5..0.5
- pointing: the actor plus the pointing arm reach (0.9 side, 0.62 up/sky, times cast scale) must stay
  inside 81 % of the visible half-width of the shot (wide 1.925, push_in 1.53, close 1.066, orbit 1.6,
  follow 1.53 and tracked on the single actor); the remaining 19 % (~0.33 m) is kept for the
  always-on camera float in `story-kit.js` (a 9 % look-target sway plus a small drift), so the arm
  never touches the frame edge. At scale 1 the pointing limits
  `|x| <=` are: wide 0.659 side / 0.939 up, push_in 0.339 / 0.619, orbit 0.396 / 0.676, close
  none side / 0.243 up; follow: cast scale <= 1.37. A side point (`left`/`right`) must also stay clear
  of the other actors: every other actor on the pointing side needs `0.9 x cast scale + its body
  radius + 0.05` of x-distance from the pointer (1.33 between two full-size actors), otherwise the
  arm would pass through the neighbour (error: `pointing ... would reach into actor ...`). An `up`/`sky`
  point by an actor in profile (facing left/right) leans ~0.45 x cast scale up-forward toward its
  facing direction, so it can land on a neighbour standing right in front of it: turn the pointer to
  `front` first (the turn must end at or before the point's `at`) or keep the two farther apart.
- props: `x` in -3..3, `z` in -3..1, `scale` in 0.4..1.8
- overlap-safe spacing (x/z distance; mirrors `core/runtime/story-kit.js` footprints):
  - actor body radius = 0.38 x cast scale x kind factor (person 1.0, fox 1.0, owl 0.9, bird 0.74)
  - prop radius (times prop `scale`): tree 0.8, bush 0.75, rock 0.78, sign 0.5, chest 0.5, key 0.2,
    lantern 0.25, door 0.63, hat 0.56; `field` is flat and exempt
  - two actors: `bodyA + bodyB + 0.2` (0.96 for two full-size actors)
  - prop vs actor: `body + prop radius + 0.1` (chest vs full-size actor 0.98, tree 1.28, lantern 1.1 -> 0.75)
  - prop vs prop: `radiusA + radiusB + 0.04`
  - a `walk_to` path (placed x to destination, same z) must keep the actor-to-prop / actor-to-actor
    distance clear along the whole path; other actors and props may not sit in the way
  - a `fall` lies from the actor's root x toward `dir` for 2.45 x its size: non-field props need
    `0.45 x size + prop radius` clearance from that body (fox: chest 0.95, tree 1.25), other actors
    `0.45 x size + their body radius + 0.1`. `fall` is rejected in a `close` shot.
- timing per actor: a `walk_to` or `turn` may not overlap that actor's `point` (a point holds from
  `at` to `at + dur`; finish a walk/turn before it starts, start any walk/turn at or after it ends)

### Writing rules

- Plain ASCII English only, no markup. Spoken words: riddle 28-70 (~25-35 s), fable 85-165 (~45-60 s).
- Forbid-list: violence, weapons, adult content, profanity, real people/brands, religion, politics.
- Narrate only actions a toy can show (`walk_to`, `point`, `jump`, `appear`, `turn`, `fall`, `vanish`,
  `grow`). Words such as "fly", "swim", "fight", "run", "climb", "dance" are rejected by the validator.
- Riddles: the `answer` (core word too: "a shadow" -> "shadow") and `reveal` must not appear in the
  title or any text before the reveal scene.
- `reveal` text must contain the answer word (case-insensitive).

### Templates

**Riddle — 4 beats** (`format: "riddle"`, exactly 4 scenes):

1. Setup (spoken): show the toy character in a look and ask the riddle's first clue.
2. Clue (spoken): a second clue, one or two toy actions.
3. Silent pause (`"pause": 4`): no narration, no actions, no reveal. The camera drifts and the character
   idles/blinks; the film is really silent here.
4. Reveal (spoken): the last scene, with `"reveal"` (the answer in capitals) and narration that names
   the answer for the first time. Never speak or show the answer before this scene.

**Fable — 6 beats** (`format: "fable"`, 6 scenes, no `answer`):

1. Character and flaw (spoken): introduce the hero and its flaw in the first look.
2. Flaw in action (spoken): the hero acts out the flaw (fall, jump, turn away).
3. Turning point (spoken): a second character arrives or a key object appears; change the look or shot.
4. Small helper / choice (spoken): the helper acts (appear, walk, vanish); use a different shot.
5. Act of change (spoken): the hero tries again (turn, grow, point) and it works.
6. Lesson / resolution (spoken): land the lesson in one simple sentence. A fable may add a short
   `"reveal"` banner in its last scene, or leave it out.

Cast voices: each cast member may set `voice` and `rate`; a scene's `speaker` picks that member's
voice for its narration. Scenes may override with their own `voice` / `rate`.

## Writer (tools/write-story.mjs)

- Inputs: env `TOPIC`, `FORMAT` (`fable` | `riddle`, default `riddle`), optional `VOICE` (defaults:
  riddle `en-GB-RyanNeural`, fable `en-US-GuyNeural`), `LLM_API_KEY`, `LLM_MODEL`, `LLM_BASE_URL`,
  optional `LLM_RETRY_BASE_MS`, `LLM_TIMEOUT_MS`; args `--out <story.json>` (default
  `out/generated/story.json`). Up to 4 LLM attempts.
- The system prompt contains this schema summary (enums, meanings, forbid-list, templates) plus one
  complete fable example and one complete riddle example. The model must return JSON only, never code.
- Every reply is parsed (fenced blocks accepted) and validated by `tools/validate-story.mjs`. On
  failure the exact validator errors are fed back and the model is asked again, up to 4 attempts total.
  HTTP 429/5xx are retried with backoff. The API key is never printed.
- Outputs: `<out>` (validated story) and `<out>.report.json` (attempts, validator errors per attempt,
  resolved voice/format/topic/model, duration of each call — never the key).

## Pipeline (tools/build-story.mjs)

1. Validate the story JSON; any error stops the build before TTS.
2. edge-tts (`core/audio/tts_align.py`, unchanged) per spoken scene with `--voice` and `--rate`.
   Voice precedence: scene `voice` -> cast `speaker.voice` -> story `voice` (rate likewise).
   Only `engine: "edge-tts"` is accepted; the offline fallback is rejected.
3. Voice-first timeline (same as `tools/build-explainer.mjs`): each spoken scene starts after the
   previous scene's audio + 0.35 s; pause scenes last exactly `pause` seconds with no gap;
   0.8 s tail after the last scene. Outputs `timings.json` (all scenes), `voice-timings.json`
   (spoken scenes only, fed to unchanged `tools/assemble_voice.py`) and `captions.srt`.
4. Silent 3D render with `tools/story-render.mjs`; page errors, console errors and
   `webglcontextlost` fail the render.
5. `core/audio/mix_master.py --bgm none --voice voice.wav --voice-offset 0` -> voice-only master
   normalized to -14 LUFS; the pause is real digital silence.
6. `ffmpeg` mux without `-shortest`: video re-encoded with `scale=in_range=pc:out_range=tv,format=yuv420p`
   (libx264 crf 18), audio AAC 192k 48 kHz.

## Quality

- `high` (default): antialias on, PCFSoft shadow map 1024, ACES Filmic tone mapping, standard/toon
  materials, no PMREM, no environment maps.
- `low`: antialias off, shadow map off (same geometry, lights, materials, overlay).
- `tools/story-compare.mjs` writes `quality-compare.json` (wall time, s/frame, peak RSS, size, gate result).

## Gate (tools/story-gate.mjs)

ffprobe (1080x1920, h264, yuv420p, 30 fps, exactly 1 video + 1 AAC stream, |video-audio| <= 0.15 s,
frame count), volumedetect (-30..-12 dB), blackdetect (zero), freezedetect (`n=0.003:d=0.5`, zero —
covers the pause), silencedetect -50 dB (real silence covering every pause window, no other
silence > 1.5 s, trailing silence allowed only at the very end), 8 evenly spaced frames (gray std >= 8,
consecutive diff >= 0.5), named stills (0.5 s, scene starts, mid walk/jump/point/appear/turn/fall/
vanish, grow peak, pause start/mid/end, reveal, last second) plus a pause-motion pixel diff,
caption/SRT match and first-word sync (<= 0.15 s), answer secrecy, page health, render timing and peak
RSS from `/usr/bin/time -v`.
