# Scene JSON schema (explainer2d)

A scene file is one JSON object that drives the whole film. Rendering is fully
deterministic: the narration text, the actors, the flows and the camera are all
data, and no LLM runs at render time. (An optional drafting helper,
`tools/write-scene.mjs`, can ask an OpenAI-compatible model to write a scene
file from a topic; its output must pass this same schema and validator.)
Everything timing-related is a **fraction of the scene**, never seconds — the
real clock comes from the synthesized voice.

Authoritative machine-readable schema (structure only):
[`templates/explainer2d/schema.json`](../templates/explainer2d/schema.json).
Semantic rules are enforced by [`tools/validate-scene.mjs`](../tools/validate-scene.mjs)
and documented below. Run it on every edit:

```
node tools/validate-scene.mjs examples/dns.json
```

It prints one line per problem as `<JSON pointer>: <plain-language message>`
and exits `1` if there is any error, `0` otherwise. `--json` gives the same list
as JSON.

## Top level

```json
{
  "title": "How DNS turns a name into an address",
  "voice": "en-US-ChristopherNeural",
  "scenes": [ { ... }, { ... }, { ... } ]
}
```

| key | type | rules |
| --- | --- | --- |
| `title` | string | 1–80 characters, plain printable ASCII, no markup, must contain English letters. Shown as the small kicker in the header band and used as the release notes. |
| `voice` | string | exactly `en-US-ChristopherNeural` (male) or `en-US-AriaNeural` (female). One voice for the whole film. |
| `scenes` | array | 3–10 scenes, in order. |

Unknown keys anywhere are an error. Every string is capped in length and may
not contain markup characters `<` `>` `{` `}` `` ` ``.

## Scene

```json
{
  "narration": "If it has no answer stored, the resolver asks the root and the top level servers.",
  "title": "The resolver asks around",
  "actors": [ ... ],
  "flows": [ ... ],
  "highlight": [ "resolver" ],
  "camera": { "focus": "resolver" }
}
```

| key | required | rules |
| --- | --- | --- |
| `narration` | yes | ASCII English only (letters, digits, space and `.,;:!?'"()-`), 4–60 words. This exact text is sent to edge-tts for this scene; the resulting audio duration is the scene's length. |
| `title` | yes | 1–28 characters, drawn in the black header band. |
| `actors` | yes | 1–5 actors. A scene with an empty actor list is an empty scene and is rejected. |
| `flows` | no | up to 8 flows (default `[]`). |
| `highlight` | no | array of distinct actor ids to emphasize, e.g. the actor the narration is talking about (default `[]`). |
| `camera` | no | `{ "focus": <actor id or null> }` (default `{ "focus": null }`). Non-null focus gently zooms toward that actor. |

## Actor

```json
{ "id": "resolver", "type": "server", "x": 0.82, "y": 0.24, "label": "Resolver" }
```

| key | rules |
| --- | --- |
| `id` | 1–24 characters, lowercase `a-z`, digits and `_`, starting with a letter. Unique within the scene. |
| `type` | one of the fixed enum below. |
| `x`, `y` | numbers on the normalised grid: `0…1` left→right and top→bottom of the diagram area (not the raw frame; the template maps the grid into the safe diagram rectangle). |
| `label` | 1–20 characters, drawn under the actor icon as a chip. |

No two actors in a scene may be closer than a grid distance of **0.30**
(`hypot(dx, dy) >= 0.30`), so icons and labels cannot pile up.

### Actor types (enum)

| type | drawn as | one-line meaning |
| --- | --- | --- |
| `client` | browser / computer card with screen and stand | a user's computer or browser |
| `server` | rack-style server slab with vents and status light | a server that stores or serves something |
| `load_balancer` | splitter box with fan-out ports | a splitter that spreads traffic across servers |
| `router` | round router puck with directional arrows | a network device that forwards packets between networks |
| `cache` | small fast-store cylinder with a "fast" bolt | a small fast store of recently used answers |
| `database` | stacked disk cylinder | a store of organized records |
| `record` | document card (answer, file, data item) | a document, answer, file or data item |
| `person` | head-and-shoulders figure in a blue top | a human user or role (not a machine) |
| `phone` | upright smartphone with a blue screen | a smartphone or mobile device |
| `cloud` | soft white-and-blue cloud puffs | the internet or a remote computing service |
| `lock` | gold padlock with a steel shackle | encryption, a padlock or protected data |
| `key` | gold key with a ring and teeth | a cryptographic key, password or secret credential |
| `shield` | blue heraldic shield with a mint check mark | a certificate, firewall or security guard that verifies trust |
| `packet` | envelope with a row of coloured data bytes | a small unit of data travelling on a network |
| `magnifier` | magnifying glass with a light-blue lens | inspection, lookup, search or verification |

The enum is a fixed vocabulary of 15 actor types. It is the vocabulary the
renderer can draw reliably at 1080×1920 from plain canvas 2D with the
`system-arch-iso` palette (one icon function per type in
`templates/explainer2d/icons.js`; `templates/explainer2d/icons.html` is the icon
sheet test page). If you need an actor that is not in this list, pick the
nearest listed type and say what it is in the `label`.

## Flow

```json
{ "from": "resolver", "to": "root", "at": 0.08, "label": "Ask root" }
{ "from": "server", "to": "browser", "at": 0.3, "both": true, "payload": "encrypted" }
```

| key | rules |
| --- | --- |
| `from`, `to` | actor ids that exist in this scene, and they must differ. |
| `at` | number `0…1`: the fraction of the scene at which the packet leaves `from`. It travels to `to` over the next 16% of the scene. |
| `label` | optional, 1–16 characters. At most **3 labelled flows per scene**. |
| `both` | optional boolean. `true` draws a two-way arrow (arrowheads at both ends), so one flow replaces two opposite flows. |
| `payload` | optional, `"plain"` or `"encrypted"`. The moving dot is white for plain (default) and gold with a small padlock for encrypted. |

A flow that starts at `at: 0.1` starts at 10% of that scene's audio duration,
whatever that duration turns out to be. Nothing in this file is in seconds.

## Timings, captions and voice-first layout

The scene file never states durations. `tools/build-explainer.mjs` does:

1. validate the scene file;
2. call `core/audio/tts_align.py` once per scene (edge-tts) to get that
   scene's real audio duration and word boundaries; the job fails if the engine
   is not `edge-tts` or the audio is silent;
3. lay scenes on a timeline: scene *i* starts at
   `sum(previous scene audio durations + 0.35 s gap)` and lasts its own audio
   duration; the film ends `0.8 s` after the last scene ends;
4. write `out/<name>/timings.json`;
5. build 2-line caption phrases (at most 7 words per line) from the word
   boundaries and write `out/<name>/captions.srt` (the SRT is a deliverable;
   the burned-in captions come from the same cue list, not from upstream
   `build-film`);
6. render the template with the computed duration and mix the voice at offset 0
   with low ducked BGM, loudness normalised to −14 LUFS.
7. mux picture and mix into `out/<name>/final.mp4` without `-shortest`, and
   normalise the H.264 picture from the renderer's full-range `yuvj420p` to
   standard limited-range `yuv420p` (the post-render gate checks it).

So the same JSON can be re-voiced and the picture (flows, captions, highlights)
follows the new voice automatically.

## Template wiring (for reference)

`templates/explainer2d/index.html` is one page on `ExplainerStage`
(`core/runtime/stage.js`). It reads:

- `?scene=<url>` or `window.__SCENE__` — the scene object above;
- `?timings=<url>` or `window.__TIMINGS__` — `timings.json` produced by the
  build (optional for a quick preview; without it each scene falls back to
  4 s).

All text is drawn through `st.drawText` / `st.drawChip` so the dense readcheck
and the up-stream readcheck can see every string. Captions are drawn inside
the 9:16 safe area as two centred lines.

Actor icons live in `templates/explainer2d/icons.js` (one function per type);
`templates/explainer2d/icons.html` draws all 15 on labelled tiles, and
`node tools/icon-sheet.mjs out/icon-sheet` renders that page to
`out/icon-sheet/icon-sheet.png` (uploaded as a CI artifact).

## AI writer (optional drafting helper)

`tools/write-scene.mjs` drafts a scene JSON from a topic with any
OpenAI-compatible `/chat/completions` endpoint (plain `fetch`, no extra
dependencies). Environment: `TOPIC`, `BEATS` (default 6), `VOICE` (default
`en-US-ChristopherNeural`), `LLM_API_KEY`, `LLM_MODEL`, `LLM_BASE_URL`.
The system prompt embeds this document, the actor enum with one-line meanings,
and both example files. The reply is parsed tolerant of code fences, run
through the validator, and on errors the exact error list is sent back to the
model (max 4 attempts; HTTP 429/5xx retried with backoff). The output is always
re-validated before it is written, so AI-written scenes obey every rule above.
In the `explainer` workflow, fill the `topic` input (and optionally `beats`) to
use the writer; leave `topic` empty to build `scene_file` directly. The API key
is never printed. `tests/mock-llm.mjs` proves the retry loop against a local
mock server.

## Validation quick reference

| rule | where enforced |
| --- | --- |
| structure, required keys, unknown keys, types, lengths, enums, markup ban | `schema.json` + validator |
| 3–10 scenes, 4–60 narration words, ASCII English narration | validator |
| unique actor ids, flows/highlight/camera reference existing ids | validator |
| no two actors closer than 0.30 grid | validator |
| max 5 actors, max 3 labelled flows per scene, max 8 flows per scene | validator |
| flow `both` boolean; flow `payload` one of `plain`, `encrypted` | `schema.json` + validator |
| non-empty scene (>= 1 actor, non-empty narration) | validator |

See [`tests/`](../tests) for deliberately broken files that must fail with the
matching messages (`node tests/run-validator-tests.mjs`).
