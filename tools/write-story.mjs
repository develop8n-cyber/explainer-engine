#!/usr/bin/env node
/**
 * tools/write-story.mjs — AI writer: topic -> validated Story3D story JSON (riddle or fable).
 *
 * Env:
 *   TOPIC         required. The subject of the riddle or fable.
 *   FORMAT        "riddle" (default) or "fable".
 *   VOICE         optional default voice override (default: riddle en-GB-RyanNeural, fable en-US-GuyNeural).
 *   LLM_API_KEY   API key for the OpenAI-compatible provider (never printed).
 *   LLM_MODEL     model name.
 *   LLM_BASE_URL  base URL (e.g. https://api.openai.com/v1); /chat/completions is appended.
 *   LLM_RETRY_BASE_MS, LLM_TIMEOUT_MS  optional tuning (as in tools/write-scene.mjs).
 *
 * Uses plain fetch (no new dependencies). The system prompt includes docs/story-schema.md,
 * every enum with a one-line meaning, the forbid-list, both templates (4-beat riddle,
 * 6-beat fable), and one complete riddle example + one complete fable example. The reply
 * must be ONLY a JSON object (code fences tolerated). Every reply is run through
 * tools/validate-story.mjs (validateStory); on errors the exact validator error list is sent
 * back to the model, up to 4 LLM attempts total. HTTP 429/5xx responses are retried with
 * exponential backoff. The model only ever writes JSON, never code.
 *
 * Usage: node tools/write-story.mjs [--out <story.json>]
 * Default output: out/generated/story.json (also writes <out>.report.json).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ACTIONS, COLORS, DEFAULTS, FORBIDDEN_ACTIONS_ALWAYS, FORBIDDEN_CONTENT, FORMATS, LOOKS, PROPS,
  SHOTS, VOICES, validateStory,
} from "./validate-story.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAX_ATTEMPTS = 4; // total LLM calls: initial answer + retries after validation errors
const HTTP_RETRIES = 4; // per call, for 429 / 5xx / network errors
const DEFAULT_RETRY_BASE_MS = Number(process.env.LLM_RETRY_BASE_MS || 600);
const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS || 90000); // per HTTP request

const SHOT_LIMITS = {
  wide: "full stage: actor |x| <= 1.2; pointing arm (0.9 side / 0.62 up, x cast scale) fits when |x| <= 0.65 (left/right) or 0.93 (up/sky)",
  push_in: "slow zoom: actor |x| <= 0.9; pointing fits when |x| <= 0.33 (left/right) or 0.61 (up/sky) - keep an actor that points in a push_in near the centre",
  close: "tight portrait: at most 2 actors, every actor needs cast scale <= 1.1, |x| <= 0.4; pointing left/right does not fit (needs cast scale <= 0.95); pointing up/sky fits near the centre (|x| <= 0.24 at scale 1); no fall action",
  orbit: "camera arcs around the stage: |x| <= 0.85; pointing fits when |x| <= 0.39 (side) or 0.67 (up/sky)",
  follow: "camera tracks the only actor in the scene as it walks: exactly 1 actor (no other actors), |x| <= 1.1 for the actor and for walk_to; pointing fits for cast scale <= 1.37",
};

const KIND_MEANINGS = {
  person: "a toy person (default if unsure)",
  fox: "a toy fox with a bushy tail, default orange",
  owl: "a toy owl with big eyes, default brown",
  bird: "a small toy bird (drawn at 0.74x size), default blue",
};
const LOOK_MEANINGS = {
  "meadow-day": "bright sunny meadow with green hills",
  "forest-night": "dark blue night forest with stars, moon, pines and fireflies",
  "snow-dawn": "pale pink-blue dawn with snow, frosted pines and a warm light",
};
const SHOT_MEANINGS = {
  wide: "full stage, both characters and props visible",
  push_in: "slow zoom toward the actors (more intimate)",
  close: "tight close-up on one or two actors (best for a reaction or a quiet clue)",
  orbit: "camera arcs slowly around the stage (a dramatic reveal or a feeling of wonder)",
  follow: "camera tracks the single actor as it walks (a journey or a search; use exactly one actor in this scene)",
};
const PROP_MEANINGS = {
  tree: "tall tree; pine in forest-night / snow-dawn, snowy in snow-dawn",
  bush: "round bush",
  rock: "grey rock",
  sign: "wooden signpost (no text on it)",
  field: "flower meadow patch lying on the ground (place it behind the actors: z -1.6..-1.0)",
  chest: "wooden chest with a golden lock",
  key: "large golden key standing upright",
  lantern: "small lantern that gives a warm glowing light",
  door: "free-standing wooden door in a frame",
  hat: "purple pointed wizard-style hat with a gold band",
};
const ACTION_MEANINGS = {
  walk_to: "walks to x (2-link leg IK, feet stay on the ground)",
  point: "points with an arm to dir (left | right | up | sky); the actor does not turn",
  jump: "hops up and lands (height 0.2-1.2)",
  appear: "pops up from nothing (use it the first time a character arrives in a scene)",
  turn: "turns in place to face to (front | left | right)",
  fall: "topples sideways in dir (left | right) and stays down until the cut",
  vanish: "shrinks, spins and disappears (the actor is hidden afterwards)",
  grow: "grows to scale times normal size (1.1-2.2, default 1.5) with a small overshoot",
};
const ACTION_KEYS = {
  walk_to: "x (required) + optional at, dur",
  point: "dir (required) + optional at, dur",
  jump: "optional height, at, dur",
  appear: "optional at, dur",
  turn: "optional to, at, dur",
  fall: "optional dir, at, dur",
  vanish: "optional at, dur",
  grow: "optional scale, at, dur",
};

function fail(msg) {
  console.error(`WRITE-STORY ERROR: ${msg}`);
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let API_KEY = "";
function redact(s) {
  let out = String(s ?? "");
  if (API_KEY) out = out.split(API_KEY).join("[REDACTED]");
  return out;
}

function chatUrl(baseUrl) {
  let u;
  try {
    u = new URL(baseUrl);
  } catch {
    fail(`LLM_BASE_URL is not a valid URL: "${baseUrl}" (expected something like https://api.openai.com/v1).`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    fail(`LLM_BASE_URL must start with http:// or https:// (got "${u.protocol}").`);
  }
  const clean = u.pathname.replace(/\/+$/, "");
  u.pathname = clean.endsWith("/chat/completions") ? clean : `${clean}/chat/completions`;
  return u.toString();
}

function backoffMs(httpTry, retryAfterHeader) {
  if (retryAfterHeader) {
    const s = Number(retryAfterHeader);
    if (Number.isFinite(s) && s >= 0) return Math.min(s * 1000, 5000);
  }
  return Math.min(8000, DEFAULT_RETRY_BASE_MS * Math.pow(2, httpTry - 1));
}

async function callModel(messages, cfg) {
  let lastErr = "";
  for (let httpTry = 1; httpTry <= HTTP_RETRIES; httpTry++) {
    const payload = { model: cfg.model, messages, temperature: 0.5 };
    // OpenRouter reasoning models can spend minutes thinking and return no content; disable reasoning there.
    if (/(^|\.)openrouter\.ai$/i.test(new URL(cfg.url).hostname)) payload.reasoning = { enabled: false };
    let res;
    try {
      res = await fetch(cfg.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
    } catch (e) {
      const timedOut = e && (e.name === "TimeoutError" || e.name === "AbortError");
      lastErr = timedOut
        ? `request timed out after ${cfg.timeoutMs} ms`
        : `network error: ${redact(e && e.message ? e.message : e)}`;
      console.error(`  LLM HTTP try ${httpTry}/${HTTP_RETRIES} failed: ${lastErr}`);
      if (httpTry === HTTP_RETRIES) break;
      await sleep(backoffMs(httpTry, null));
      continue;
    }
    let bodyText;
    try {
      bodyText = await res.text();
    } catch (e) {
      const timedOut = e && (e.name === "TimeoutError" || e.name === "AbortError");
      lastErr = timedOut
        ? `request timed out while reading reply after ${cfg.timeoutMs} ms`
        : `network error while reading reply: ${redact(e && e.message ? e.message : e)}`;
      console.error(`  LLM HTTP try ${httpTry}/${HTTP_RETRIES} failed: ${lastErr}`);
      if (httpTry === HTTP_RETRIES) break;
      await sleep(backoffMs(httpTry, null));
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      lastErr = `HTTP ${res.status}: ${redact(bodyText.slice(0, 300))}`;
      console.error(`  LLM HTTP try ${httpTry}/${HTTP_RETRIES} retryable: ${lastErr}`);
      if (httpTry === HTTP_RETRIES) break;
      const wait = backoffMs(httpTry, res.headers.get("retry-after"));
      console.error(`  backing off ${wait} ms`);
      await sleep(wait);
      continue;
    }
    if (!res.ok) {
      throw new Error(`LLM request failed with HTTP ${res.status}: ${redact(bodyText.slice(0, 600))}`);
    }
    let data;
    try {
      data = JSON.parse(bodyText);
    } catch {
      throw new Error(`LLM response body was not JSON (HTTP ${res.status}): ${redact(bodyText.slice(0, 300))}`);
    }
    const choice = data && data.choices && data.choices[0];
    const content = choice && (choice.message ? choice.message.content : choice.text);
    const text = Array.isArray(content)
      ? content.map((p) => (typeof p === "string" ? p : p && typeof p.text === "string" ? p.text : "")).join("")
      : content;
    if (typeof text !== "string" || !text.trim()) {
      throw new Error("LLM response contained no message content");
    }
    return text;
  }
  throw new Error(`LLM request failed after ${HTTP_RETRIES} HTTP tries: ${lastErr}`);
}

// Parse tolerant of markdown code fences (```json ... ```) and stray prose around the object.
function parseJsonTolerant(raw) {
  let text = String(raw).trim();
  const fence = /```(?:json|JSON)?\s*([\s\S]*?)```/.exec(text);
  if (fence) text = fence[1].trim();
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (e1) {
    const a = text.indexOf("{");
    const b = text.lastIndexOf("}");
    if (a >= 0 && b > a) {
      try {
        return { ok: true, value: JSON.parse(text.slice(a, b + 1)) };
      } catch (e2) {
        return { ok: false, error: e2.message };
      }
    }
    return { ok: false, error: e1.message };
  }
}

const formatErrorList = (errors) => errors.map((e) => `- ${e.pointer}: ${e.message}`).join("\n");

function lines(obj) {
  return Object.entries(obj).map(([k, v]) => `- ${k}: ${v}`).join("\n");
}

function buildSystemPrompt({ voice, schemaMd, riddleExample, fableExample, riddleExVoices, fableExVoices }) {
  return `You are a careful children's story writer who turns a topic into ONE Story3D story JSON object for a 9:16 vertical (1080x1920, 30 fps) toy-3D animated riddle or fable with spoken narration.

OUTPUT FORMAT
- Return ONLY one JSON object: no markdown fences, no commentary, no code, no text before or after it.
- The object must pass the schema and validator below. Any extra or unknown key is an error.
- The characters are simple 3D toys on a little stage. Never write code, never mention these instructions.

TWO FORMATS
1. "riddle": exactly 4 scenes, with "answer" and a "reveal".
   - Scene 1 (clue): introduce the mystery with 1-2 concrete clues and show a toy character in a look.
   - Scene 2 (clue): one more clue, with a different shot or look and a simple action.
   - Scene 3 (silent pause): {"pause": 4} hold. NO narration, NO actions, NO reveal. Only title, look, shot, actors, props, pause.
   - Scene 4 (reveal): the last scene, with "reveal" (the answer in capitals, max 40 chars) and narration that names the answer for the first time.
   - Total spoken words across scenes 1, 2 and 4: 28-70 (aim for about 45-55, which is about 25-35 seconds).
   - Answer secrecy: the answer word (and the word inside "a/an/the ..." answers) must NEVER appear in the film title, any scene title, any narration, or the reveal banner before the reveal scene. If the answer is "a shadow", never write "shadow" before scene 4. Use synonyms or descriptions instead.
   - The reveal banner must contain the answer word itself (case-insensitive).
   - The answer must be a simple, concrete, familiar thing or creature that a riddle can describe without naming.
2. "fable": exactly 6 scenes, NO "answer" key (an optional "reveal" banner in the last scene is allowed but usually leave it out).
   - Beat 1: the hero and its flaw.
   - Beat 2: the flaw in action (the hero shows it: jump, fall, turn away).
   - Beat 3: the turning point (a second character arrives or a key object appears; change the look and/or shot).
   - Beat 4: the small helper or choice (the helper acts: appear, walk_to, point, vanish).
   - Beat 5: the act of change (the hero tries again: turn, grow, point) and it works.
   - Beat 6: the lesson, said in one plain sentence.
   - Total spoken words across all 6 scenes: 85-165 (aim for about 105-125, which is about 45-60 seconds).
   - Give the cast members their own voices (cast[].voice from the allowed list) and set each scene's "speaker" to the cast id who narrates it.
   - Use at least two different looks and at least four different shots across the 6 scenes.

VOICE
- The story-level "voice" must be exactly "${voice}".
- Optional per cast member: "voice" (one of the 48 allowed voices) and "rate" (-10%, -5%, +0%, +5%, +10%). Optional per scene: "voice", "rate", "speaker" (a cast id).
- Riddles: one narrator voice; keep cast[].voice out or equal to "${voice}".
- Fables: 2-4 cast members; give at most two of them a different voice from "${voice}", picked from the allowed list (for example en-GB-SoniaNeural, en-GB-ThomasNeural, en-US-JennyNeural, en-US-AnaNeural, en-US-AriaNeural, en-GB-MaisieNeural). A speaker only speaks if that cast member is in the scene.

SPOKEN NARRATION RULES (the validator rejects violations)
- Each non-pause scene needs "narration": plain ASCII English, 4-45 words, one clear idea. Only ASCII letters, digits, spaces and . , ; : ! ? ' " - ( ). No smart quotes, no em dashes, no ellipsis character, no markup < > { } \`.
- Write only what a toy can show with these actions: ${ACTIONS.join(", ")}.
- NEVER use these words in the title, scene titles, narration or reveal (forbidden content or actions a toy cannot show): ${[...FORBIDDEN_CONTENT, ...FORBIDDEN_ACTIONS_ALWAYS].join(", ")}.
  In particular do NOT write "open/opens/closed/lift/pick/hide/carry/push/pull/run/fly/sing/dance/sleep/eat". Say it another way: "the lid will not move", "the chest stays shut", "the door stands in the snow", "a soft tune", "stays still", "tips over".
- Use action verbs only for things that happen on screen: walk, walks, hop, hops, jump, jumps, point, points, turn, turns, fall, falls, tip, tips, tumble, tumbles, appear, appears, pop, pops, vanish, vanishes, fade, fades, grow, grows, peep, peeps, blink, blinks, wait, waits, glow, glows, shine, shines. Prefer describing what the viewer sees.

STORY RULES AND LIMITS (all enforced by the validator)
- Root keys: version (must be 1), format, title, answer (riddle only), voice, rate (optional), quality (optional), cast, scenes. No other keys anywhere.
- title: 1-80 chars. Scene title: 1-40 chars. reveal: 1-40 chars. answer: 1-40 chars (riddle only).
- cast: 1-4 members, each {"id", "kind", "color" (optional), "scale" (optional 0.45-1.4; use 1.0), "voice" (optional), "rate" (optional)}. id: lowercase letters/digits/underscore, starts with a letter, max 24 chars, unique.
- scenes: 3-8 (riddle 4, fable 6). Each scene: title, look, shot, actors (1-4), props (0-10), actions (0-8), narration/pause/reveal/voice/rate/speaker as allowed. Actors, props and actions must reference cast ids / actor ids that exist in THAT scene.
- Color: ${COLORS.join(", ")}. Rates: -10%, -5%, +0%, +5%, +10%.
- Actors: {"id": cast id, "x": number, "z": optional -0.5..0.5, "facing": optional front | left | right}.
- Props: {"type": one of ${PROPS.join(", ")}, "x": -3..3, "z": -3..1, "scale": optional 0.4-1.8}.
- SPACING (checked as distance in the x/z plane so nothing overlaps; smaller kinds have smaller bodies: bird 0.74x, owl 0.9x, fox and person 1.0x their cast scale):
  - body radius = 0.38 x cast scale x kind factor. Prop radius (times prop scale): tree 0.8, bush 0.75, rock 0.78, sign 0.5, chest 0.5, key 0.2, lantern 0.25, door 0.63, hat 0.56; "field" is flat on the ground and exempt from every spacing rule.
  - two actors: at least bodyA + bodyB + 0.2 apart (0.96 for two full-size actors; red and hazel in the fable example are 1.1 apart).
  - a prop and an actor: at least body + prop radius + 0.1 apart (chest or sign vs a full-size actor: 0.98; tree: 1.28; bush: 1.23; door: 1.11; hat: 1.04; lantern at scale 1.1: 0.75; key at scale 0.6: 0.60).
  - two non-field props: at least radiusA + radiusB + 0.04 apart (do not stack or touch props).
  - a walk_to: the whole path from the actor's placed x to its destination (same z) must stay at least that same actor-to-prop / actor-to-actor distance clear of every prop and every other actor.
  - a fall: the toppled actor lies from its root x toward the fall direction for 2.45 x its size (e.g. 2.45 for the fox). Keep every non-field prop at least 0.45 x size + its radius away from that lying body (for the fox: chest 0.95, tree 1.25, lantern 0.7). In a fall scene, put background props behind the fall line (z <= -1.2) or leave the fall path empty.
- Layout hints: trees, bushes and rocks are wide: park them in the back corners (x -2.6..-1.5 or 1.5..2.6, z -3..-2). A chest is 0.92 wide and 0.82 tall: stand it at least 1.0 from the actor. Keys are small: use scale 0.55-0.7 and place them 0.65-0.85 from the actor. A lantern lights the scene: use scale 1.0-1.3. Remember the camera only sees roughly x -2..2 (wide) or -1.6..1.6 (push_in, orbit, follow) around the actors, so props far outside that are simply off-screen.
- Actions: {"actor": actor id, "action": one of ${ACTIONS.join(", ")}, "at": optional 0..0.95, "dur": optional 0.05..0.95} plus ONLY the keys that action uses: ${Object.entries(ACTION_KEYS).map(([k, v]) => `${k}: ${v}`).join("; ")}. "at" and "dur" are fractions of the scene and at + dur must be <= 1. For one actor, a walk_to or turn must never overlap its point: finish the walk/turn before the point starts, and start any walk_to or turn at or after the point ends (at + dur). Leave a small gap (0.05) between actions of the same actor.
- A character can only be shown walking to a place in the scene. If an actor should start somewhere else, set its actors[].x.
- Framing per shot (actor |x| must stay as close to the centre as the shot needs):
${lines(SHOT_LIMITS)}
- Pointing left/right must never reach into another actor: the arm spans 0.9 x cast scale toward dir, so every other actor on that side of the pointer must stand at least (0.9 x cast scale + that actor's body radius + 0.05) farther in x (a full-size actor needs 1.33 from the pointer, a bird 0.9). When two actors face each other, have them point up/sky or away, keep them 1.33+ apart before a point, or drop the point. Pointing up/sky never reaches sideways into an actor's body, BUT in profile (an actor facing left/right) an up/sky point leans its arm ~0.45 x cast scale up-forward toward the facing direction, so it can poke a neighbour standing in front of it: when two actors are within ~1.5 of each other in x, have the pointer turn to front first (a turn action that ends at or before the point's "at") and then point up/sky, or keep them farther apart.
- Scenes with "close", "follow" or "turn/fall/vanish/grow" give the film variety; use each shot only where it helps the beat.

KINDS (enum) AND MEANING
${lines(KIND_MEANINGS)}

LOOKS (enum) AND MEANING
${lines(LOOK_MEANINGS)}

SHOTS (enum) AND MEANING
${lines(SHOT_MEANINGS)}

PROPS (enum) AND MEANING
${lines(PROP_MEANINGS)}

ACTIONS (enum) AND MEANING
${lines(ACTION_MEANINGS)}

EXAMPLES OF GOOD CONFIGURATIONS
- Riddle example voices: ${riddleExVoices}
- Fable example voices: ${fableExVoices}

FULL SCHEMA DOCUMENTATION (docs/story-schema.md)
${schemaMd}

FULL RIDDLE EXAMPLE JSON (examples/riddle-night-watcher.json)
${riddleExample}

FULL FABLE EXAMPLE JSON (examples/fable-snow-key.json)
${fableExample}
`;
}

function userPromptFor(topic, format, voice) {
  if (format === "riddle") {
    return `Topic for a riddle: ${topic}

Write a 4-scene riddle story JSON about this topic now (riddle answer = the subject of the topic; keep the answer word out of every scene before the reveal).
Use the voice "${voice}". Return ONLY the JSON object.`;
  }
  return `Topic for a fable: ${topic}

Write a 6-scene fable story JSON about this topic now (the lesson of the fable should follow naturally from the topic).
Use the voice "${voice}". Return ONLY the JSON object.`;
}

async function main() {
  process.chdir(ROOT);
  const args = process.argv.slice(2);
  const outIdx = args.indexOf("--out");
  const outArg = outIdx >= 0 ? args[outIdx + 1] : "out/generated/story.json";
  if (!outArg) fail("--out needs a file path.");
  const outAbs = path.resolve(ROOT, outArg);
  const outRel = path.relative(ROOT, outAbs).split(path.sep).join("/");

  const topic = (process.env.TOPIC || "").trim();
  if (!topic) fail('TOPIC is empty. Set TOPIC (the workflow input "topic"), for example TOPIC="a riddle whose answer is the moon".');

  const format = ((process.env.FORMAT || "riddle").trim().toLowerCase() || "riddle");
  if (!FORMATS.includes(format)) fail(`FORMAT must be one of ${FORMATS.join(", ")} (got "${format}").`);

  const voice = (process.env.VOICE || "").trim() || DEFAULTS[format];
  if (!VOICES.includes(voice)) fail(`unsupported VOICE "${voice}". It must be one of the 48 voices verified in .github/workflows/voices.yml.`);

  API_KEY = (process.env.LLM_API_KEY || "").trim();
  const model = (process.env.LLM_MODEL || "").trim();
  const baseUrl = (process.env.LLM_BASE_URL || "").trim();
  const missing = [
    ["LLM_API_KEY", API_KEY],
    ["LLM_MODEL", model],
    ["LLM_BASE_URL", baseUrl],
  ].filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) {
    fail(`missing required environment variable${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}. Add ${missing.length === 1 ? "it" : "them"} as repository secret${missing.length === 1 ? "" : "s"} (LLM_API_KEY, LLM_MODEL, LLM_BASE_URL).`);
  }
  const url = chatUrl(baseUrl);
  const cfg = { apiKey: API_KEY, model, baseUrl, url, timeoutMs: LLM_TIMEOUT_MS };

  let schemaMd, riddleExample, fableExample;
  try {
    schemaMd = fs.readFileSync(path.join(ROOT, "docs/story-schema.md"), "utf8");
    riddleExample = fs.readFileSync(path.join(ROOT, "examples/riddle-night-watcher.json"), "utf8");
    fableExample = fs.readFileSync(path.join(ROOT, "examples/fable-snow-key.json"), "utf8");
  } catch (e) {
    fail(`could not read prompt reference files (docs/story-schema.md, examples/riddle-night-watcher.json, examples/fable-snow-key.json): ${e.message}`);
  }
  const riddleEx = JSON.parse(riddleExample);
  const fableEx = JSON.parse(fableExample);
  const riddleExVoices = `story voice ${riddleEx.voice}, one narrator`;
  const fableExVoices = fableEx.cast.map((c) => `${c.id} (${c.kind}) -> ${c.voice || fableEx.voice}`).join(", ");

  const systemPrompt = buildSystemPrompt({ voice, schemaMd, riddleExample, fableExample, riddleExVoices, fableExVoices });
  const userPrompt = userPromptFor(topic, format, voice);
  let messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt },
  ];

  console.log(`write-story: topic="${topic}" format=${format} voice=${voice} model=${model} url=${url} maxAttempts=${MAX_ATTEMPTS}`);
  const attempts = [];
  let accepted = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    console.log(`write-story: LLM attempt ${attempt}/${MAX_ATTEMPTS}`);
    let raw;
    try {
      raw = await callModel(messages, cfg);
    } catch (e) {
      fs.mkdirSync(path.dirname(outAbs), { recursive: true });
      fs.writeFileSync(`${outAbs}.report.json`, JSON.stringify({
        ok: false, topic, format, voice, model, baseUrl, url, maxAttempts: MAX_ATTEMPTS,
        attempts: [...attempts, { attempt, outcome: "llm-error", error: redact(e.message) }],
        finishedAt: new Date().toISOString(),
      }, null, 2) + "\n", "utf8");
      fail(`LLM call failed on attempt ${attempt}/${MAX_ATTEMPTS}: ${redact(e.message)}`);
    }

    const parsed = parseJsonTolerant(raw);
    let errors;
    if (!parsed.ok) {
      errors = [{ pointer: "/", message: `not valid JSON: ${parsed.error}` }];
    } else {
      errors = validateStory(parsed.value);
    }

    if (!errors.length) {
      attempts.push({ attempt, outcome: "accepted" });
      accepted = parsed.value;
      break;
    }

    const errText = formatErrorList(errors);
    attempts.push({ attempt, outcome: "rejected", errorCount: errors.length, errors: errors.map((e) => `${e.pointer}: ${e.message}`) });
    console.error(`write-story: attempt ${attempt} rejected by validator (${errors.length} error${errors.length === 1 ? "" : "s"}):\n${errText}`);
    if (attempt === MAX_ATTEMPTS) break;
    messages = [
      ...messages,
      { role: "assistant", content: raw },
      {
        role: "user",
        content: `Your story JSON failed validation with ${errors.length} error${errors.length === 1 ? "" : "s"}:\n${errText}\n\nFix every error and return ONLY the corrected JSON object. `
          + `For every forbidden or unsupported word, rewrite that sentence with different words. `
          + `For every framing error, move the actor or walk_to destination closer to the centre (or use the wide shot). `
          + `For word-count errors, add or trim narration words. Keep everything that was already valid unchanged.`,
      },
    ];
  }

  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  if (!accepted) {
    const last = attempts[attempts.length - 1];
    const report = {
      ok: false, topic, format, voice, model, baseUrl, url, maxAttempts: MAX_ATTEMPTS,
      attempts, finishedAt: new Date().toISOString(),
    };
    fs.writeFileSync(`${outAbs}.report.json`, JSON.stringify(report, null, 2) + "\n", "utf8");
    const lastList = last && last.errors && last.errors.length ? "\n" + last.errors.map((x) => `- ${x}`).join("\n") : "";
    fail(`all ${MAX_ATTEMPTS} attempts failed; no valid story was produced. Last attempt: ${last ? last.outcome : "unknown"}${lastList}`);
  }

  fs.writeFileSync(outAbs, JSON.stringify(accepted, null, 2) + "\n", "utf8");
  const report = {
    ok: true, topic, format, voice, model, baseUrl, url, maxAttempts: MAX_ATTEMPTS,
    acceptedAttempt: attempts.length, attempts, output: outRel,
    title: accepted.title, storyFormat: accepted.format, scenes: accepted.scenes.length,
    answer: accepted.answer, cast: accepted.cast.map((c) => `${c.id}:${c.kind}:${c.voice || accepted.voice}`),
    finishedAt: new Date().toISOString(),
  };
  fs.writeFileSync(`${outAbs}.report.json`, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(`write-story: OK on attempt ${attempts.length}/${MAX_ATTEMPTS}: ${outRel} ("${accepted.title}", ${accepted.format}, ${accepted.scenes.length} scenes, voice ${accepted.voice})`);
  for (const a of attempts) {
    if (a.outcome === "rejected") console.log(`  attempt ${a.attempt}: rejected with ${a.errorCount} validator error(s)`);
  }
}

main().catch((e) => fail(e && e.message ? redact(e.message) : String(e)));
