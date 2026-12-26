#!/usr/bin/env node
// Story JSON validator for templates/story3d.
// Mirrors templates/story3d/schema.json and adds the semantic rules:
// unique ids, references, cast/prop spacing, the content + unsupported-action
// forbid-list, riddle answer secrecy, and the spoken word budget.
//
// Usage: node tools/validate-story.mjs <story.json> [--json]
// Exit 0 on success, 1 on any error (plain-language list: "<pointer>: <message>").

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Every voice below was verified by the CI voice lab (workflow voices.yml,
// run 51733166017): the 44 voices edge-tts lists for English plus the 4 named
// candidates edge-tts no longer lists but still synthesizes (Maisie, Ryan,
// Sonia, Thomas). Each produced audio at -10%, +0% and +5%.
export const VOICES = [
  "en-AU-NatashaNeural", "en-AU-WilliamMultilingualNeural",
  "en-CA-ClaraNeural", "en-CA-LiamNeural",
  "en-GB-HollieNeural", "en-GB-MaisieNeural", "en-GB-OliverNeural", "en-GB-RyanNeural", "en-GB-SoniaNeural", "en-GB-ThomasNeural",
  "en-HK-SamNeural", "en-HK-YanNeural",
  "en-IE-ConnorNeural", "en-IE-EmilyNeural",
  "en-IN-NeerjaExpressiveNeural", "en-IN-NeerjaNeural", "en-IN-PrabhatNeural",
  "en-KE-AsiliaNeural", "en-KE-ChilembaNeural",
  "en-NG-AbeoNeural", "en-NG-EzinneNeural",
  "en-NZ-MitchellNeural", "en-NZ-MollyNeural",
  "en-PH-JamesNeural", "en-PH-RosaNeural",
  "en-SG-LunaNeural", "en-SG-WayneNeural",
  "en-TZ-ElimuNeural", "en-TZ-ImaniNeural",
  "en-US-AnaNeural", "en-US-AndrewMultilingualNeural", "en-US-AndrewNeural", "en-US-AriaNeural",
  "en-US-AvaMultilingualNeural", "en-US-AvaNeural", "en-US-BrianMultilingualNeural", "en-US-BrianNeural",
  "en-US-ChristopherNeural", "en-US-EmmaMultilingualNeural", "en-US-EmmaNeural", "en-US-EricNeural",
  "en-US-GuyNeural", "en-US-JennyNeural", "en-US-MichelleNeural", "en-US-RogerNeural", "en-US-SteffanNeural",
  "en-ZA-LeahNeural", "en-ZA-LukeNeural",
];

export const DEFAULTS = { riddle: "en-GB-RyanNeural", fable: "en-US-GuyNeural" };
export const FORMATS = ["riddle", "fable"];
export const KINDS = ["person", "fox", "owl", "bird"];
export const COLORS = ["red", "orange", "gold", "yellow", "green", "teal", "blue", "purple", "pink", "brown", "grey", "white", "black"];
export const LOOKS = ["meadow-day", "forest-night", "snow-dawn"];
export const SHOTS = ["wide", "push_in", "close", "orbit", "follow"];
export const ACTIONS = ["walk_to", "point", "jump", "appear", "turn", "fall", "vanish", "grow"];
export const PROPS = ["tree", "bush", "rock", "sign", "field", "chest", "key", "lantern", "door", "hat"];
export const POINT_DIRS = ["left", "right", "up", "sky"];
export const FACINGS = ["front", "left", "right"];
export const TURN_TO = ["left", "right", "front"];
export const RATES = ["-10%", "-5%", "+0%", "+5%", "+10%"];

export const LIMITS = {
  scenesMin: 3,
  scenesMax: 8,
  titleMax: 80,
  sceneTitleMax: 40,
  revealMax: 40,
  answerMax: 40,
  narrationWordsMin: 4,
  narrationWordsMax: 45,
  riddleSpokenWordsMin: 28,
  riddleSpokenWordsMax: 70,
  fableSpokenWordsMin: 85,
  fableSpokenWordsMax: 165,
  castMin: 1,
  castMax: 4,
  actorsPerSceneMax: 4,
  propsPerSceneMax: 10,
  actionsPerSceneMax: 8,
  idMax: 24,
  pauseMinSec: 2,
  pauseMaxSec: 10,
  actorXAbs: 1.2,
  pushInXAbs: 0.9,
  pointSideXAbs: 0.85,
  pointSidePushInXAbs: 0.6,
  pointUpXAbs: 1.05,
  pointUpPushInXAbs: 0.8,
  actorZAbs: 0.5,
  propXAbs: 3.0,
  propZMin: -3.0,
  propZMax: 1.0,
  actorScaleMin: 0.45,
  actorScaleMax: 1.4,
  propScaleMin: 0.4,
  propScaleMax: 1.8,
};

// Per-shot 9:16 framing (mirrors computeCamera in core/runtime/story-kit.js):
// halfWidth = half of the visible world width at the actor plane (fov 34, 9:16).
export const SHOT_FRAMING = {
  wide: { actorXAbs: 1.2, halfWidth: 1.925 },
  push_in: { actorXAbs: 0.9, halfWidth: 1.53 },
  // close-up: pointing limits are nearly zero, and a full-body "fall" does not fit (rejected)
  close: { actorXAbs: 0.4, halfWidth: 1.066, maxScale: 1.1, maxActors: 2 },
  orbit: { actorXAbs: 0.85, halfWidth: 1.6 },
  // follow: the camera is centred on the first actor, so only one actor fits in the frame
  follow: { actorXAbs: 1.1, halfWidth: 1.53, tracksActor: true, maxActors: 1 },
};
// World-unit reach of a pointing arm from the actor centre (at actor scale 1).
export const POINT_REACH = { side: 0.9, up: 0.62 };
// Fraction of the visible half-width a pointing pose may fill; the rest is reserved for the
// always-on camera float in core/runtime/story-kit.js (so the arm never touches the frame edge).
export const FRAME_SAFE = 0.81;
// Overlap-safe spacing (mirrors core/runtime/story-kit.js geometry). Footprints are world
// half-extents at scale 1: an actor's body radius; a prop's widest horizontal reach including
// the small random yaw (±0.25 rad) the kit applies. Actors also use their kind's size factor.
export const KIND_SCALE = { person: 1.0, fox: 1.0, owl: 0.9, bird: 0.74 };
export const ACTOR_FOOTPRINT = 0.38;
export const PROP_FOOTPRINT = {
  tree: 0.8, bush: 0.75, rock: 0.78, sign: 0.5, field: 0, chest: 0.5, key: 0.2, lantern: 0.25, door: 0.63, hat: 0.56,
};
export const ACTOR_GAP_MARGIN = 0.2;
export const SPACING_MARGIN = 0.1;
export const PROP_PROP_MARGIN = 0.04;
// A toppled actor lies from its root out to ~2.45x its size, with a body radius of ~0.45x.
export const FALL_REACH_WORLD = 2.45;
export const FALL_BODY_RADIUS = 0.45;
const framingFor = (shot) => SHOT_FRAMING[SHOTS.includes(shot) ? shot : "wide"];
const shotLabel = (shot) => (shot === "orbit" ? "an orbit shot" : `a ${shot} shot`);
const activeFirstActor = (scene) => {
  const a0 = Array.isArray(scene.actors) ? scene.actors.find(isObj) : null;
  return a0 && typeof a0.id === "string" ? a0.id : null;
};

// Forbid-list: violence, adult content, profanity, real people/brands, religion/politics.
export const FORBIDDEN_CONTENT = [
  "kill", "kills", "killed", "killing", "murder", "murders", "murdered", "blood", "bloody",
  "gun", "guns", "knife", "knives", "sword", "swords", "weapon", "weapons", "fight", "fights",
  "fighting", "fought", "war", "wars", "bomb", "bombs", "shoot", "shoots", "shot", "stab",
  "stabs", "stabbed", "punch", "punches", "punched", "attack", "attacks", "attacked", "dead",
  "death", "die", "dies", "died", "corpse", "violence", "violent", "hurt", "hurts", "wounded",
  "wound", "sex", "sexual", "naked", "nude", "porn", "kiss", "kisses", "kissed", "romance",
  "romantic", "girlfriend", "boyfriend", "lover", "marry", "married", "wedding", "drug", "drugs",
  "alcohol", "beer", "wine", "cigarette", "smoking", "vape", "damn", "hell", "stupid", "idiot",
  "hate", "hates", "curse", "swear", "politics", "political", "president", "election", "trump",
  "biden", "musk", "elon", "google", "apple", "disney", "marvel", "pokemon", "minecraft", "god",
  "jesus", "allah", "buddha", "church", "religion", "religious",
];

// Actions that can never be shown by the toy rig (even after Stage C).
export const FORBIDDEN_ACTIONS_ALWAYS = [
  "fly", "flies", "flying", "flew", "swim", "swims", "swimming", "swam", "run", "runs", "running",
  "ran", "climb", "climbs", "climbing", "climbed", "throw", "throws", "throwing", "threw", "catch",
  "catches", "catching", "caught", "dance", "dances", "dancing", "danced", "sing", "sings",
  "singing", "sang", "sleep", "sleeps", "sleeping", "slept", "eat", "eats", "eating", "ate",
  "drink", "drinks", "drinking", "drank", "read", "reads", "reading", "write", "writes", "writing",
  "wrote", "open", "opens", "opening", "opened", "close", "closes", "closing", "closed", "lift",
  "lifts", "lifting", "lifted", "carry", "carries", "carrying", "carried", "push", "pushes",
  "pushing", "pushed", "pull", "pulls", "pulling", "pulled", "build", "builds", "building", "built",
  "cook", "cooks", "cooking", "cooked", "bake", "bakes", "baking", "baked", "draw", "draws",
  "drawing", "drew", "paint", "paints", "painting", "painted", "drive", "drives", "driving", "drove",
  "ride", "rides", "riding", "rode", "dig", "digs", "digging", "dug", "wash", "washes", "washing",
  "washed", "clean", "cleans", "cleaning", "cleaned", "kick", "kicks", "kicking", "kicked", "bite",
  "bites", "biting", "bit", "scratch", "scratches", "scratching", "scratched", "grab", "grabs",
  "grabbing", "grabbed", "seize", "seizes", "pick", "picks", "picking", "picked", "chase", "chases",
  "chasing", "chased", "hide", "hides", "hiding", "hid", "splash", "splashes", "splashing",
];

// These become legal when their action is present in ACTIONS (Stage C).
const EXTENDED_MOTION_WORDS = {
  turn: ["turn", "turns", "turning", "turned"],
  fall: ["fall", "falls", "falling", "fell", "fallen"],
  vanish: ["vanish", "vanishes", "vanishing", "vanished"],
  grow: ["grow", "grows", "growing", "grew", "grown"],
};

const MARKUP = ["<", ">", "{", "}", "`"];
const NARRATION_ALLOWED = /^[A-Za-z0-9 .,;:!?'"()\-]+$/;
const TEXT_ALLOWED = /^[A-Za-z0-9 .,;:!?'"()\-]+$/;
const ID_RE = /^[a-z][a-z0-9_]*$/;

const ROOT_REQUIRED = ["version", "format", "title", "voice", "cast", "scenes"];
const ROOT_KEYS = ["version", "format", "title", "answer", "voice", "rate", "quality", "cast", "scenes"];
const CAST_KEYS = ["id", "kind", "color", "scale", "voice", "rate"];
const SCENE_KEYS = ["title", "look", "shot", "narration", "pause", "reveal", "voice", "rate", "speaker", "actors", "props", "actions"];
const ACTOR_KEYS = ["id", "x", "z", "facing"];
const PROP_KEYS = ["type", "x", "z", "scale"];
const ACTION_KEYS = ["actor", "action", "at", "dur", "x", "height", "dir", "to", "scale"];

const esc = (k) => String(k).replace(/~/g, "~0").replace(/\//g, "~1");
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const typeName = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r = (x) => Math.round(x * 1000) / 1000;

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Whole-word matcher for each phrase in a list.
function findWords(text, words) {
  const found = [];
  const low = String(text).toLowerCase();
  for (const w of words) {
    const re = new RegExp(`\\b${escapeRe(w.toLowerCase())}\\b`, "i");
    if (re.test(low) && !found.includes(w)) found.push(w);
  }
  return found;
}

function checkUnknownKeys(obj, allowed, ptr, add) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      add(`${ptr}/${esc(key)}`, `unknown key "${key}". Allowed keys here: ${allowed.join(", ")}.`);
    }
  }
}

function checkRequired(obj, required, ptr, add) {
  for (const key of required) {
    if (!(key in obj)) add(ptr || "/", `missing required key "${key}".`);
  }
}

function checkPlainText(str, ptr, add, { narration = false } = {}) {
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const code = ch.codePointAt(0);
    if (MARKUP.includes(ch)) {
      add(ptr, `contains markup character "${ch}". Markup characters < > { } \` are not allowed.`);
      return;
    }
    if (code < 32 || code > 126) {
      add(ptr, `must be plain printable ASCII; found character "${ch}" (code ${code}).`);
      return;
    }
  }
  if (narration) {
    const bad = [...str].find((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) <= 126 && !NARRATION_ALLOWED.test(ch));
    if (bad) add(ptr, `must be plain English: character "${bad}" is not allowed. Use letters, digits, spaces and . , ; : ! ? ' " - ( ).`);
  } else {
    const bad = [...str].find((ch) => !TEXT_ALLOWED.test(ch));
    if (bad) add(ptr, `must be plain English: character "${bad}" is not allowed.`);
  }
}

function checkForbiddenContent(str, ptr, add) {
  const hits = findWords(str, FORBIDDEN_CONTENT);
  if (hits.length) {
    add(ptr, `contains forbidden word "${hits[0]}". The forbid-list blocks violence, adult content, profanity, real people/brands, religion and politics.`);
  }
}

function checkUnsupportedActions(str, ptr, add, allowedActions) {
  const banned = [...FORBIDDEN_ACTIONS_ALWAYS];
  for (const [action, forms] of Object.entries(EXTENDED_MOTION_WORDS)) {
    if (!allowedActions.includes(action)) banned.push(...forms);
  }
  const hits = findWords(str, banned);
  if (hits.length) {
    add(ptr, `narrates action "${hits[0]}" that the characters cannot show on screen. Only narrate visible actions: ${allowedActions.join(", ")}.`);
  }
}

function validateVoiceField(value, ptr, add) {
  if (typeof value !== "string") add(ptr, `must be a string (got ${typeName(value)}).`);
  else if (!VOICES.includes(value)) add(ptr, `unknown voice "${value}". Allowed verified voices: ${VOICES.join(", ")}.`);
}

function validateRateField(value, ptr, add) {
  if (typeof value !== "string") add(ptr, `must be a string like "+0%" (got ${typeName(value)}).`);
  else if (!RATES.includes(value)) add(ptr, `unknown rate "${value}". Allowed rates: ${RATES.join(", ")}.`);
}

function validateId(value, ptr, add, what) {
  if (typeof value !== "string") {
    add(ptr, `must be a string (got ${typeName(value)}).`);
    return false;
  }
  if (!ID_RE.test(value) || value.length > LIMITS.idMax) {
    add(ptr, `${what} id must be ${LIMITS.idMax} characters or fewer of lowercase letters, digits and underscores, starting with a letter (got "${value}").`);
    return false;
  }
  return true;
}

export function validateStory(input) {
  const errors = [];
  const add = (pointer, message) => errors.push({ pointer, message });
  const ctx = { format: "riddle", answer: null, answerCore: null, allowedActions: ACTIONS };

  if (!isObj(input)) {
    add("/", `the story file must be a JSON object with "version", "format", "title", "voice", "cast" and "scenes" (got ${typeName(input)}).`);
    return errors;
  }
  checkUnknownKeys(input, ROOT_KEYS, "", add);
  checkRequired(input, ROOT_REQUIRED, "", add);

  // ----- version -----
  if ("version" in input && input.version !== 1) {
    add("/version", `must be 1 (got ${JSON.stringify(input.version)}).`);
  }

  // ----- format -----
  if ("format" in input) {
    if (typeof input.format !== "string") add("/format", `must be a string (got ${typeName(input.format)}).`);
    else if (!FORMATS.includes(input.format)) add("/format", `unknown format "${input.format}". Allowed formats: ${FORMATS.join(", ")}.`);
    else ctx.format = input.format;
  }

  // ----- title -----
  if ("title" in input) {
    if (typeof input.title !== "string") add("/title", `must be a string (got ${typeName(input.title)}).`);
    else {
      const t = input.title;
      if (!t.trim()) add("/title", "must not be empty.");
      if (t.length > LIMITS.titleMax) add("/title", `must be at most ${LIMITS.titleMax} characters (got ${t.length}).`);
      checkPlainText(t, "/title", add);
      checkForbiddenContent(t, "/title", add);
      if (!/[A-Za-z]/.test(t)) add("/title", "must contain English letters.");
    }
  }

  // ----- answer (required for riddles) -----
  if (ctx.format === "riddle") {
    if (!("answer" in input)) add("/answer", 'missing required key "answer": a riddle must name its answer.');
  } else if ("answer" in input) {
    add("/answer", "fables do not have an answer key; remove it.");
  }
  if ("answer" in input) {
    const a = input.answer;
    if (typeof a !== "string") add("/answer", `must be a string (got ${typeName(a)}).`);
    else {
      if (!a.trim()) add("/answer", "must not be empty.");
      if (a.length > LIMITS.answerMax) add("/answer", `must be at most ${LIMITS.answerMax} characters (got ${a.length}).`);
      checkPlainText(a, "/answer", add);
      checkForbiddenContent(a, "/answer", add);
      if (a.trim()) {
        ctx.answer = a.trim().toLowerCase();
        // the word(s) that actually give the answer away ("a shadow" -> "shadow")
        ctx.answerCore = ctx.answer.replace(/^(a|an|the)\s+/, "") || ctx.answer;
      }
    }
  }

  // ----- voice + rate -----
  if ("voice" in input) validateVoiceField(input.voice, "/voice", add);
  if ("rate" in input) validateRateField(input.rate, "/rate", add);

  // ----- quality -----
  if ("quality" in input && !["high", "low"].includes(input.quality)) {
    add("/quality", `unknown quality "${input.quality}". Allowed: high, low.`);
  }

  // ----- cast -----
  const castMap = new Map();
  if ("cast" in input) {
    if (!Array.isArray(input.cast)) {
      add("/cast", `must be an array of characters (got ${typeName(input.cast)}).`);
    } else {
      if (input.cast.length < LIMITS.castMin || input.cast.length > LIMITS.castMax) {
        add("/cast", `must contain between ${LIMITS.castMin} and ${LIMITS.castMax} characters (got ${input.cast.length}).`);
      }
      input.cast.forEach((member, j) => {
        const cp = `/cast/${j}`;
        if (!isObj(member)) {
          add(cp, `must be an object (got ${typeName(member)}).`);
          return;
        }
        checkUnknownKeys(member, CAST_KEYS, cp, add);
        checkRequired(member, ["id", "kind"], cp, add);
        let idOk = false;
        if ("id" in member) {
          idOk = validateId(member.id, `${cp}/id`, add, "cast");
          if (idOk && castMap.has(member.id)) {
            add(`${cp}/id`, `duplicate cast id "${member.id}" (already used at ${castMap.get(member.id).ptr}/id).`);
            idOk = false;
          }
        }
        if ("kind" in member) {
          if (typeof member.kind !== "string") add(`${cp}/kind`, `must be a string (got ${typeName(member.kind)}).`);
          else if (!KINDS.includes(member.kind)) add(`${cp}/kind`, `unknown character kind "${member.kind}". Allowed kinds: ${KINDS.join(", ")}.`);
        }
        if ("color" in member) {
          if (typeof member.color !== "string") add(`${cp}/color`, `must be a string (got ${typeName(member.color)}).`);
          else if (!COLORS.includes(member.color)) add(`${cp}/color`, `unknown colour "${member.color}". Allowed colours: ${COLORS.join(", ")}.`);
        }
        if ("scale" in member) {
          const s = member.scale;
          if (!isNum(s)) add(`${cp}/scale`, `must be a number (got ${typeName(s)}).`);
          else if (s < LIMITS.actorScaleMin || s > LIMITS.actorScaleMax) add(`${cp}/scale`, `must be between ${LIMITS.actorScaleMin} and ${LIMITS.actorScaleMax} (got ${s}).`);
        }
        if ("voice" in member) validateVoiceField(member.voice, `${cp}/voice`, add);
        if ("rate" in member) validateRateField(member.rate, `${cp}/rate`, add);
        if (idOk && !castMap.has(member.id)) castMap.set(member.id, { kind: member.kind, ptr: cp, index: j, voice: member.voice, rate: member.rate, scale: isNum(member.scale) ? member.scale : 1 });
      });
    }
  }
  const castIds = () => [...castMap.keys()].map((s) => `"${s}"`).join(", ") || "(none)";
  // Body radius of a cast member as rendered (cast scale x kind size factor).
  const actorFoot = (id) => {
    const c = castMap.get(id);
    const sc = c && isNum(c.scale) ? c.scale : 1;
    const ks = c && KINDS.includes(c.kind) ? KIND_SCALE[c.kind] : 1;
    return ACTOR_FOOTPRINT * sc * ks;
  };
  const propFoot = (type, scale) => (typeof type === "string" ? (PROP_FOOTPRINT[type] ?? 0.3) : 0.3) * (isNum(scale) ? scale : 1);
  // Shortest distance from point (px,pz) to the segment (x1,z1)-(x2,z2).
  const segDist = (px, pz, x1, z1, x2, z2) => {
    const dx = x2 - x1, dz = z2 - z1;
    const len2 = dx * dx + dz * dz;
    const u = len2 > 1e-12 ? Math.max(0, Math.min(1, ((px - x1) * dx + (pz - z1) * dz) / len2)) : 0;
    return Math.hypot(px - (x1 + u * dx), pz - (z1 + u * dz));
  };

  // ----- scenes -----
  let totalSpokenWords = 0;
  let pauseCount = 0;
  let revealSceneIndex = -1;
  let revealSceneCount = 0;
  const sceneTexts = []; // { index, texts: [{ptr, text}] }

  if ("scenes" in input) {
    if (!Array.isArray(input.scenes)) {
      add("/scenes", `must be an array of scenes (got ${typeName(input.scenes)}).`);
    } else {
      const scenes = input.scenes;
      if (scenes.length < LIMITS.scenesMin || scenes.length > LIMITS.scenesMax) {
        add("/scenes", `must contain between ${LIMITS.scenesMin} and ${LIMITS.scenesMax} scenes (got ${scenes.length}).`);
      }
      scenes.forEach((scene, i) => {
        const sp = `/scenes/${i}`;
        if (!isObj(scene)) {
          add(sp, `must be an object (got ${typeName(scene)}).`);
          return;
        }
        checkUnknownKeys(scene, SCENE_KEYS, sp, add);
        checkRequired(scene, ["title", "look", "shot", "actors"], sp, add);
        const isPause = "pause" in scene;
        const texts = [];

        // title
        if ("title" in scene) {
          const t = scene.title;
          if (typeof t !== "string") add(`${sp}/title`, `must be a string (got ${typeName(t)}).`);
          else {
            if (!t.trim()) add(`${sp}/title`, "must not be empty.");
            if (t.length > LIMITS.sceneTitleMax) add(`${sp}/title`, `must be at most ${LIMITS.sceneTitleMax} characters (got ${t.length}).`);
            checkPlainText(t, `${sp}/title`, add);
            checkForbiddenContent(t, `${sp}/title`, add);
            texts.push({ ptr: `${sp}/title`, text: t, unsupportedCheck: false });
          }
        }

        // look
        if ("look" in scene) {
          if (typeof scene.look !== "string") add(`${sp}/look`, `must be a string (got ${typeName(scene.look)}).`);
          else if (!LOOKS.includes(scene.look)) add(`${sp}/look`, `unknown look "${scene.look}". Allowed looks: ${LOOKS.join(", ")}.`);
        }

        // shot
        if ("shot" in scene) {
          if (typeof scene.shot !== "string") add(`${sp}/shot`, `must be a string (got ${typeName(scene.shot)}).`);
          else if (!SHOTS.includes(scene.shot)) add(`${sp}/shot`, `unknown shot "${scene.shot}". Allowed shots: ${SHOTS.join(", ")}.`);
        }

        // pause
        if (isPause) {
          pauseCount += 1;
          const p = scene.pause;
          if (!isNum(p)) add(`${sp}/pause`, `must be a number of seconds (got ${typeName(p)}).`);
          else if (p < LIMITS.pauseMinSec || p > LIMITS.pauseMaxSec) add(`${sp}/pause`, `must be between ${LIMITS.pauseMinSec} and ${LIMITS.pauseMaxSec} seconds (got ${p}).`);
          if ("narration" in scene) add(`${sp}/narration`, "a pause scene is silent: remove narration or remove pause.");
          if ("actions" in scene) add(`${sp}/actions`, "a pause scene is a silent hold with only subtle idle motion: remove actions.");
          if ("reveal" in scene) add(`${sp}/reveal`, "a pause scene cannot show the reveal; put the reveal in the spoken reveal scene.");
        }

        // narration
        if ("narration" in scene) {
          const n = scene.narration;
          if (typeof n !== "string") add(`${sp}/narration`, `must be a string (got ${typeName(n)}).`);
          else if (!isPause) {
            const np = `${sp}/narration`;
            const trimmed = n.trim();
            if (!trimmed) add(np, `must not be empty: write ${LIMITS.narrationWordsMin} to ${LIMITS.narrationWordsMax} words of English narration.`);
            for (let k = 0; k < n.length; k++) {
              const code = n.charCodeAt(k);
              if (code > 126 || code < 32) {
                add(np, `must be ASCII English text; found non-ASCII/control character "${n[k]}" (code ${code}) at position ${k}.`);
                break;
              }
            }
            const mk = MARKUP.find((ch) => n.includes(ch));
            if (mk) add(np, `contains markup character "${mk}". Markup characters < > { } \` are not allowed.`);
            const bad = [...n].find((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) <= 126 && !NARRATION_ALLOWED.test(ch));
            if (bad) add(np, `must be plain English: character "${bad}" is not allowed. Use letters, digits, spaces and . , ; : ! ? ' " - ( ).`);
            const words = trimmed ? trimmed.split(/\s+/).filter(Boolean) : [];
            if (words.length > 0 && words.length < LIMITS.narrationWordsMin) add(np, `must be at least ${LIMITS.narrationWordsMin} words (got ${words.length}).`);
            if (words.length > LIMITS.narrationWordsMax) add(np, `must be at most ${LIMITS.narrationWordsMax} words (got ${words.length}).`);
            if (words.length && !/[A-Za-z]/.test(trimmed)) add(np, "must contain English words.");
            totalSpokenWords += words.length;
            checkForbiddenContent(n, np, add);
            checkUnsupportedActions(n, np, add, ctx.allowedActions);
            texts.push({ ptr: np, text: n, unsupportedCheck: true });
          }
        }

        // reveal
        if ("reveal" in scene) {
          revealSceneCount += 1;
          const rv = scene.reveal;
          if (typeof rv !== "string") add(`${sp}/reveal`, `must be a string (got ${typeName(rv)}).`);
          else {
            if (!rv.trim()) add(`${sp}/reveal`, "must not be empty.");
            if (rv.length > LIMITS.revealMax) add(`${sp}/reveal`, `must be at most ${LIMITS.revealMax} characters (got ${rv.length}).`);
            checkPlainText(rv, `${sp}/reveal`, add);
            checkForbiddenContent(rv, `${sp}/reveal`, add);
            if (!/[A-Za-z]/.test(rv)) add(`${sp}/reveal`, "must contain English letters.");
            texts.push({ ptr: `${sp}/reveal`, text: rv, unsupportedCheck: false });
            revealSceneIndex = i;
          }
        }

        // voice / rate / speaker
        if ("voice" in scene) validateVoiceField(scene.voice, `${sp}/voice`, add);
        if ("rate" in scene) validateRateField(scene.rate, `${sp}/rate`, add);
        if ("speaker" in scene) {
          if (typeof scene.speaker !== "string") add(`${sp}/speaker`, `must be a cast id string (got ${typeName(scene.speaker)}).`);
          else if (!castMap.has(scene.speaker)) add(`${sp}/speaker`, `references unknown cast member "${scene.speaker}". Known cast: ${castIds()}.`);
        }

        // actors
        const sceneActors = new Map(); // id -> {x,z}
        const actors = Array.isArray(scene.actors) ? scene.actors : null;
        if ("actors" in scene) {
          if (!Array.isArray(scene.actors)) {
            add(`${sp}/actors`, `must be an array of actors (got ${typeName(scene.actors)}).`);
          } else if (scene.actors.length === 0) {
            add(`${sp}/actors`, "scene is empty: add at least 1 actor.");
          } else if (scene.actors.length > LIMITS.actorsPerSceneMax) {
            add(`${sp}/actors`, `at most ${LIMITS.actorsPerSceneMax} actors per scene (got ${scene.actors.length}).`);
          }
        }
        actors?.forEach((actor, j) => {
          const ap = `${sp}/actors/${j}`;
          if (!isObj(actor)) {
            add(ap, `must be an object (got ${typeName(actor)}).`);
            return;
          }
          checkUnknownKeys(actor, ACTOR_KEYS, ap, add);
          checkRequired(actor, ["id", "x"], ap, add);
          let idOk = false;
          if ("id" in actor) {
            if (typeof actor.id !== "string") add(`${ap}/id`, `must be a cast id string (got ${typeName(actor.id)}).`);
            else if (!castMap.has(actor.id)) add(`${ap}/id`, `references unknown cast member "${actor.id}". Known cast: ${castIds()}.`);
            else if (sceneActors.has(actor.id)) add(`${ap}/id`, `actor "${actor.id}" is already placed in this scene at ${sp}/actors/${sceneActors.get(actor.id).index}.`);
            else idOk = true;
          }
          if ("x" in actor) {
            const x = actor.x;
            if (!isNum(x)) add(`${ap}/x`, `must be a number (got ${typeName(x)}).`);
            else if (Math.abs(x) > LIMITS.actorXAbs) add(`${ap}/x`, `must be between -${LIMITS.actorXAbs} and ${LIMITS.actorXAbs} (got ${x}).`);
          }
          if ("z" in actor) {
            const z = actor.z;
            if (!isNum(z)) add(`${ap}/z`, `must be a number (got ${typeName(z)}).`);
            else if (Math.abs(z) > LIMITS.actorZAbs) add(`${ap}/z`, `must be between -${LIMITS.actorZAbs} and ${LIMITS.actorZAbs} (got ${z}).`);
          }
          if ("facing" in actor) {
            if (typeof actor.facing !== "string") add(`${ap}/facing`, `must be a string (got ${typeName(actor.facing)}).`);
            else if (!FACINGS.includes(actor.facing)) add(`${ap}/facing`, `unknown facing "${actor.facing}". Allowed: ${FACINGS.join(", ")}.`);
          }
          if (idOk && isNum(actor.x)) {
            sceneActors.set(actor.id, { x: actor.x, z: isNum(actor.z) ? actor.z : 0, index: j });
          }
        });
        // actors should not occupy the same spot (keep the scene readable)
        if (actors && actors.length > 1) {
          for (let a = 0; a < actors.length; a++) {
            for (let b = a + 1; b < actors.length; b++) {
              const A = actors[a], B = actors[b];
              if (!isObj(A) || !isObj(B) || !isNum(A.x) || !isNum(B.x)) continue;
              const az = isNum(A.z) ? A.z : 0, bz = isNum(B.z) ? B.z : 0;
              const d = Math.hypot(A.x - B.x, az - bz);
              const need = r(actorFoot(A.id) + actorFoot(B.id) + ACTOR_GAP_MARGIN);
              if (d < need - 1e-9) add(`${sp}/actors/${b}`, `actor "${B.id}" is too close to actor "${A.id}" (distance ${d.toFixed(2)}, minimum ${need}). Move them farther apart.`);
            }
          }
        }
        const shotName = SHOTS.includes(scene.shot) ? scene.shot : "wide";
        const shotFrame = framingFor(shotName);
        if (actors) {
          actors.forEach((actor, j) => {
            if (isObj(actor) && isNum(actor.x) && Math.abs(actor.x) > shotFrame.actorXAbs) {
              add(`${sp}/actors/${j}/x`, shotName === "push_in"
                ? `a push_in scene is zoomed in: actor "${actor.id}" at x=${actor.x} would leave the 9:16 frame. Keep actor x between -${shotFrame.actorXAbs} and ${shotFrame.actorXAbs} in push_in scenes.`
                : `${shotLabel(shotName)} frames the stage tightly: actor "${actor.id}" at x=${actor.x} would leave the 9:16 frame. Keep actor x between -${shotFrame.actorXAbs} and ${shotFrame.actorXAbs} in ${shotName} scenes.`);
            }
          });
          if (shotName === "follow" && actors.length > shotFrame.maxActors) {
            add(`${sp}/actors`, `a follow shot tracks a single walking actor: only ${shotFrame.maxActors} actor fits in the frame (got ${actors.length}). Remove the extra actors or use another shot.`);
          }
          if (shotName === "close") {
            if (actors.length > shotFrame.maxActors) add(`${sp}/actors`, `a close shot is a tight close-up: at most ${shotFrame.maxActors} actors fit in the frame (got ${actors.length}).`);
            actors.forEach((actor, j) => {
              if (!isObj(actor) || typeof actor.id !== "string") return;
              const c = castMap.get(actor.id);
              const sc = c && isNum(c.scale) ? c.scale : 1;
              if (sc > shotFrame.maxScale) add(`${sp}/actors/${j}`, `a close shot is zoomed in: actor "${actor.id}" has scale ${sc}, which would crop the head. Use a cast scale of at most ${shotFrame.maxScale} for close-up scenes.`);
            });
          }
        }
        const placedIds = () => [...sceneActors.keys()].map((s) => `"${s}"`).join(", ") || "(none)";

        // props
        const placedProps = [];
        if ("props" in scene) {
          if (!Array.isArray(scene.props)) {
            add(`${sp}/props`, `must be an array of props (got ${typeName(scene.props)}).`);
          } else {
            if (scene.props.length > LIMITS.propsPerSceneMax) add(`${sp}/props`, `at most ${LIMITS.propsPerSceneMax} props per scene (got ${scene.props.length}).`);
            scene.props.forEach((prop, k) => {
              const pp = `${sp}/props/${k}`;
              if (!isObj(prop)) {
                add(pp, `must be an object (got ${typeName(prop)}).`);
                return;
              }
              checkUnknownKeys(prop, PROP_KEYS, pp, add);
              checkRequired(prop, ["type", "x", "z"], pp, add);
              if ("type" in prop) {
                if (typeof prop.type !== "string") add(`${pp}/type`, `must be a string (got ${typeName(prop.type)}).`);
                else if (!PROPS.includes(prop.type)) add(`${pp}/type`, `unknown prop type "${prop.type}". Allowed props: ${PROPS.join(", ")}.`);
              }
              for (const [axis, absLimit] of [["x", LIMITS.propXAbs]]) {
                if (axis in prop) {
                  const v = prop[axis];
                  if (!isNum(v)) add(`${pp}/${axis}`, `must be a number (got ${typeName(v)}).`);
                  else if (Math.abs(v) > absLimit) add(`${pp}/${axis}`, `must be between -${absLimit} and ${absLimit} (got ${v}).`);
                }
              }
              if ("z" in prop) {
                const z = prop.z;
                if (!isNum(z)) add(`${pp}/z`, `must be a number (got ${typeName(z)}).`);
                else if (z < LIMITS.propZMin || z > LIMITS.propZMax) add(`${pp}/z`, `must be between ${LIMITS.propZMin} and ${LIMITS.propZMax} (got ${z}).`);
              }
              if ("scale" in prop) {
                const s = prop.scale;
                if (!isNum(s)) add(`${pp}/scale`, `must be a number (got ${typeName(s)}).`);
                else if (s < LIMITS.propScaleMin || s > LIMITS.propScaleMax) add(`${pp}/scale`, `must be between ${LIMITS.propScaleMin} and ${LIMITS.propScaleMax} (got ${s}).`);
              }
              if (typeof prop.type === "string" && PROPS.includes(prop.type) && isNum(prop.x) && isNum(prop.z) && (!("scale" in prop) || isNum(prop.scale))) {
                const psc = isNum(prop.scale) ? prop.scale : 1;
                placedProps.push({ k, type: prop.type, x: prop.x, z: prop.z, scale: psc, ptr: pp });
                if (prop.type !== "field") {
                  for (const [aid, a] of sceneActors.entries()) {
                    const d = Math.hypot(prop.x - a.x, prop.z - a.z);
                    const need = r(actorFoot(aid) + propFoot(prop.type, psc) + SPACING_MARGIN);
                    if (d < need - 1e-9) {
                      add(pp, `prop "${prop.type}" is too close to actor "${aid}" (distance ${d.toFixed(2)}, minimum ${need}). Move the prop farther away so it does not overlap or block the character.`);
                    }
                  }
                  for (const q of placedProps.slice(0, -1)) {
                    if (q.type === "field") continue;
                    const d = Math.hypot(prop.x - q.x, prop.z - q.z);
                    const need = r(propFoot(prop.type, psc) + propFoot(q.type, q.scale) + PROP_PROP_MARGIN);
                    if (d < need - 1e-9) {
                      add(pp, `prop "${prop.type}" is too close to prop "${q.type}" at ${q.ptr} (distance ${d.toFixed(2)}, minimum ${need}). Move them farther apart so they do not overlap.`);
                    }
                  }
                }
              }
            });
          }
        }

        // walk paths and fall spots must also stay clear of props and of the other actors
        if (Array.isArray(scene.actions)) {
          scene.actions.forEach((action, k) => {
            if (!isObj(action) || !isNum(action.x) || action.action !== "walk_to" || !sceneActors.has(action.actor)) return;
            const a = sceneActors.get(action.actor);
            const foot = actorFoot(action.actor);
            for (const p of placedProps) {
              if (p.type === "field") continue;
              const need = r(foot + propFoot(p.type, p.scale) + SPACING_MARGIN);
              const d = segDist(p.x, p.z, a.x, a.z, action.x, a.z);
              if (d < need - 1e-9) {
                add(`${sp}/actions/${k}/x`, `actor "${action.actor}" would walk too close to prop "${p.type}" at ${p.ptr} (closest distance ${d.toFixed(2)} along the walk, minimum ${need}). Choose a walk_to destination whose path stays clear of the prop, or move the prop.`);
              }
            }
            for (const [bid, b] of sceneActors.entries()) {
              if (bid === action.actor) continue;
              const need = r(foot + actorFoot(bid) + ACTOR_GAP_MARGIN);
              const d = segDist(b.x, b.z, a.x, a.z, action.x, a.z);
              if (d < need - 1e-9) {
                add(`${sp}/actions/${k}/x`, `actor "${action.actor}" would walk into actor "${bid}" (closest distance ${d.toFixed(2)} along the walk, minimum ${need}). Keep the walk_to destination farther from the other actor.`);
              }
            }
          });
          scene.actions.forEach((action, k) => {
            if (!isObj(action) || action.action !== "fall" || !sceneActors.has(action.actor)) return;
            const a = sceneActors.get(action.actor);
            const at = isNum(action.at) ? action.at : 0;
            let fx = a.x;
            for (const w of scene.actions) {
              if (!isObj(w) || w.action !== "walk_to" || w.actor !== action.actor || !isNum(w.x)) continue;
              if ((isNum(w.at) ? w.at : 0) + (isNum(w.dur) ? w.dur : 0.35) <= at + 1e-6) fx = w.x;
            }
            const dir = action.dir === "left" ? -1 : 1;
            const scale = actorFoot(action.actor) / ACTOR_FOOTPRINT;
            const reachX = fx + dir * FALL_REACH_WORLD * scale;
            const bodyR = FALL_BODY_RADIUS * scale;
            for (const p of placedProps) {
              if (p.type === "field") continue;
              const need = r(bodyR + propFoot(p.type, p.scale));
              const d = segDist(p.x, p.z, fx, a.z, reachX, a.z);
              if (d < need - 1e-9) {
                add(`${sp}/actions/${k}`, `actor "${action.actor}" would topple into prop "${p.type}" at ${p.ptr} (closest distance ${d.toFixed(2)} from the fallen body, minimum ${need}). Move the prop out of the fall path or make the actor fall the other way.`);
              }
            }
            for (const [bid, b] of sceneActors.entries()) {
              if (bid === action.actor) continue;
              const need = r(bodyR + actorFoot(bid) + 0.1);
              const d = segDist(b.x, b.z, fx, a.z, reachX, a.z);
              if (d < need - 1e-9) {
                add(`${sp}/actions/${k}`, `actor "${action.actor}" would topple into actor "${bid}" (closest distance ${d.toFixed(2)} from the fallen body, minimum ${need}). Make the actor fall the other way or move them apart.`);
              }
            }
          });
        }

        // actions
        if ("actions" in scene) {
          if (!Array.isArray(scene.actions)) {
            add(`${sp}/actions`, `must be an array of actions (got ${typeName(scene.actions)}).`);
          } else {
            if (scene.actions.length > LIMITS.actionsPerSceneMax) add(`${sp}/actions`, `at most ${LIMITS.actionsPerSceneMax} actions per scene (got ${scene.actions.length}).`);
            scene.actions.forEach((action, k) => {
              const xp = `${sp}/actions/${k}`;
              if (!isObj(action)) {
                add(xp, `must be an object (got ${typeName(action)}).`);
                return;
              }
              checkUnknownKeys(action, ACTION_KEYS, xp, add);
              checkRequired(action, ["actor", "action"], xp, add);
              if ("actor" in action) {
                if (typeof action.actor !== "string") add(`${xp}/actor`, `must be an actor id string (got ${typeName(action.actor)}).`);
                else if (!sceneActors.has(action.actor)) add(`${xp}/actor`, `references actor "${action.actor}" which is not placed in this scene. Actors here: ${placedIds()}. Add it to actors[] first.`);
              }
              let act = null;
              if ("action" in action) {
                if (typeof action.action !== "string") add(`${xp}/action`, `must be a string (got ${typeName(action.action)}).`);
                else if (!ACTIONS.includes(action.action)) add(`${xp}/action`, `unknown action "${action.action}". Allowed actions: ${ACTIONS.join(", ")}.`);
                else act = action.action;
              }
              let at = 0, dur = 0.35;
              if ("at" in action) {
                if (!isNum(action.at)) add(`${xp}/at`, `must be a number between 0 and 0.95 (got ${typeName(action.at)}).`);
                else if (action.at < 0 || action.at > 0.95) add(`${xp}/at`, `must be between 0 and 0.95: the fraction of the scene where the action starts (got ${action.at}).`);
                else at = action.at;
              }
              if ("dur" in action) {
                if (!isNum(action.dur)) add(`${xp}/dur`, `must be a number between 0.05 and 0.95 (got ${typeName(action.dur)}).`);
                else if (action.dur < 0.05 || action.dur > 0.95) add(`${xp}/dur`, `must be between 0.05 and 0.95: the fraction of the scene the action takes (got ${action.dur}).`);
                else dur = action.dur;
              }
              if (isNum(action.at) && isNum(action.dur) && action.at + action.dur > 1.0001) {
                add(`${xp}/dur`, `action runs past the end of the scene: at ${action.at} + dur ${action.dur} = ${r(action.at + action.dur)} (must be <= 1).`);
              }
              if (act === "walk_to") {
                if (!("x" in action)) add(`${xp}/x`, `walk_to needs a destination "x" between -${LIMITS.actorXAbs} and ${LIMITS.actorXAbs}.`);
                else if (!isNum(action.x)) add(`${xp}/x`, `must be a number (got ${typeName(action.x)}).`);
                else if (Math.abs(action.x) > LIMITS.actorXAbs) add(`${xp}/x`, `must be between -${LIMITS.actorXAbs} and ${LIMITS.actorXAbs} (got ${action.x}).`);
                if ("height" in action) add(`${xp}/height`, "walk_to does not use height.");
                if ("dir" in action) add(`${xp}/dir`, "walk_to does not use dir.");
                if ("to" in action) add(`${xp}/to`, "walk_to does not use to; use x.");
                if ("scale" in action) add(`${xp}/scale`, "walk_to does not use scale.");
              } else if (act === "jump") {
                if ("height" in action) {
                  if (!isNum(action.height)) add(`${xp}/height`, `must be a number (got ${typeName(action.height)}).`);
                  else if (action.height < 0.2 || action.height > 1.2) add(`${xp}/height`, `must be between 0.2 and 1.2 (got ${action.height}).`);
                }
                for (const k2 of ["x", "dir", "to", "scale"]) if (k2 in action) add(`${xp}/${k2}`, `jump does not use ${k2}.`);
              } else if (act === "point") {
                if (!("dir" in action)) add(`${xp}/dir`, `point needs a direction "dir": one of ${POINT_DIRS.join(", ")}.`);
                else if (typeof action.dir !== "string") add(`${xp}/dir`, `must be a string (got ${typeName(action.dir)}).`);
                else if (!POINT_DIRS.includes(action.dir)) add(`${xp}/dir`, `unknown point direction "${action.dir}". Allowed: ${POINT_DIRS.join(", ")}.`);
                for (const k2 of ["x", "height", "to", "scale"]) if (k2 in action) add(`${xp}/${k2}`, `point does not use ${k2}.`);
              } else if (act === "appear") {
                for (const k2 of ["x", "height", "dir", "to", "scale"]) if (k2 in action) add(`${xp}/${k2}`, `appear does not use ${k2}.`);
              } else if (act === "turn") {
                if ("to" in action) {
                  if (typeof action.to !== "string") add(`${xp}/to`, `must be a string (got ${typeName(action.to)}).`);
                  else if (!TURN_TO.includes(action.to)) add(`${xp}/to`, `unknown turn target "${action.to}". Allowed: ${TURN_TO.join(", ")}.`);
                }
                for (const k2 of ["x", "height", "dir", "scale"]) if (k2 in action) add(`${xp}/${k2}`, `turn does not use ${k2}.`);
              } else if (act === "fall") {
                if ("dir" in action) {
                  if (typeof action.dir !== "string") add(`${xp}/dir`, `must be a string (got ${typeName(action.dir)}).`);
                  else if (!["left", "right"].includes(action.dir)) add(`${xp}/dir`, `fall dir must be "left" or "right" (got "${action.dir}").`);
                }
                for (const k2 of ["x", "height", "to", "scale"]) if (k2 in action) add(`${xp}/${k2}`, `fall does not use ${k2}.`);
              } else if (act === "vanish") {
                for (const k2 of ["x", "height", "dir", "to", "scale"]) if (k2 in action) add(`${xp}/${k2}`, `vanish does not use ${k2}.`);
              } else if (act === "grow") {
                if ("scale" in action) {
                  if (!isNum(action.scale)) add(`${xp}/scale`, `must be a number (got ${typeName(action.scale)}).`);
                  else if (action.scale < 1.1 || action.scale > 2.2) add(`${xp}/scale`, `grow scale multiplier must be between 1.1 and 2.2 (got ${action.scale}).`);
                }
                for (const k2 of ["x", "height", "dir", "to"]) if (k2 in action) add(`${xp}/${k2}`, `grow does not use ${k2}.`);
              }
              if (act === "fall" && shotName === "close") {
                add(xp, "fall cannot be shown in a close shot: the actor topples out of the tight frame. Use a wide, push_in, orbit or follow shot.");
              }
            });
          }
        }

        // ----- framing rules (the 9:16 camera: actor + arm must stay inside the frame)
        if (isObj(scene) && Array.isArray(scene.actions) && scene.actions.length) {
          // The pointing arm pose follows the actor's facing, so no walk_to or turn may start
          // while one of that actor's points is still in progress (a point holds until at + dur).
          const pointWindows = [];
          scene.actions.forEach((a, j) => {
            if (!isObj(a) || a.action !== "point" || typeof a.actor !== "string") return;
            pointWindows.push({ j, actor: a.actor, at: isNum(a.at) ? a.at : 0, dur: isNum(a.dur) ? a.dur : 0.35 });
          });
          scene.actions.forEach((action, k) => {
            if (!isObj(action) || (action.action !== "walk_to" && action.action !== "turn") || typeof action.actor !== "string") return;
            const mAt = isNum(action.at) ? action.at : 0;
            for (const pw of pointWindows) {
              if (pw.actor !== action.actor) continue;
              if (mAt < pw.at - 1e-6 || mAt >= pw.at + pw.dur - 1e-6) continue; // before the point is checked at the point
              add(`${sp}/actions/${k}/at`, `actor "${action.actor}" starts ${action.action === "walk_to" ? "walking" : "turning"} at ${mAt} while a point (actions/${pw.j}) is still in progress (it ends at ${r(pw.at + pw.dur)}). Start the ${action.action} at or after the point ends.`);
            }
          });
          const actions = scene.actions.filter(isObj);
          actions.forEach((action, k) => {
            if (action.action === "walk_to" && isNum(action.x) && Math.abs(action.x) > shotFrame.actorXAbs) {
              add(`${sp}/actions/${k}/x`, shotName === "push_in"
                ? `a push_in scene is zoomed in: the walk_to destination must be between -${shotFrame.actorXAbs} and ${shotFrame.actorXAbs} (got ${action.x}).`
                : `${shotLabel(shotName)} frames the stage tightly: the walk_to destination must be between -${shotFrame.actorXAbs} and ${shotFrame.actorXAbs} (got ${action.x}).`);
            }
            if (action.action !== "point" || typeof action.dir !== "string" || !POINT_DIRS.includes(action.dir)) return;
            const at = isNum(action.at) ? action.at : 0;
            const actorId = action.actor;
            const mine = actions.filter((a) => a.actor === actorId);
            let px = null;
            let blocked = false;
            let blockedTurn = false;
            for (const a of mine) {
              if (a === action) continue;
              const aAt = isNum(a.at) ? a.at : 0, aDur = isNum(a.dur) ? a.dur : 0.35;
              if (a.action === "walk_to" && isNum(a.x)) {
                if (aAt + aDur <= at + 1e-6) px = a.x;
                else if (aAt < at) blocked = true;
              } else if (a.action === "turn" && aAt + aDur > at + 1e-6 && aAt < at) {
                blockedTurn = true;
              }
            }
            if (blocked) {
              add(`${sp}/actions/${k}/at`, `actor "${actorId}" starts pointing while a walk_to is still in progress. End the walk (at + dur) at or before the point's "at".`);
              return;
            }
            if (blockedTurn) {
              add(`${sp}/actions/${k}/at`, `actor "${actorId}" starts pointing while a turn is still in progress. End the turn (at + dur) at or before the point's "at".`);
              return;
            }
            if (px === null) {
              const a0 = Array.isArray(scene.actors) ? scene.actors.find((x) => isObj(x) && x.id === actorId) : null;
              px = a0 && isNum(a0.x) ? a0.x : null;
            }
            const side = action.dir === "left" || action.dir === "right";
            const c = castMap.get(actorId);
            const sc = c && isNum(c.scale) ? c.scale : 1;
            const reach = (side ? POINT_REACH.side : POINT_REACH.up) * sc;
            // keep 19 % of the half-width free: the always-on camera float (9 % aim sway) + look drift (~1 %)
            const frameLimit = shotFrame.halfWidth * FRAME_SAFE;
            if (shotFrame.tracksActor) {
              // the follow camera is centred on the first actor, so the arm reach alone decides
              if (activeFirstActor(scene) === actorId && reach > frameLimit) {
                add(`${sp}/actions/${k}`, `actor "${actorId}" cannot point ${action.dir} in a follow shot at scale ${sc}: the arm would leave the 9:16 frame. Lower the cast scale.`);
              }
              return;
            }
            const limit = frameLimit - reach;
            if (px === null) return;
            if (limit < 0) {
              add(`${sp}/actions/${k}`, `actor "${actorId}" cannot point ${action.dir} in ${shotLabel(shotName)} at scale ${sc}: the arm would leave the 9:16 frame. Lower the cast scale or use another shot.`);
            } else if (Math.abs(px) > limit + 1e-9) {
              add(`${sp}/actions/${k}`, `actor "${actorId}" at x=${px} cannot point ${action.dir} (${shotName} shot): the arm would leave the 9:16 frame. Keep the actor within x=-${r(limit)} to ${r(limit)} (or walk it closer first).`);
            }
            // a side point must not spear a neighbouring actor: the arm spans `reach` toward dir,
            // so any other actor standing on that side needs reach + its body radius + 0.05 clearance
            if (side) {
              const dirSign = action.dir === "right" ? 1 : -1;
              for (const o of Array.isArray(scene.actors) ? scene.actors : []) {
                if (!isObj(o) || o.id === actorId || !isNum(o.x)) continue;
                const dx = (o.x - px) * dirSign;
                if (dx <= 0) continue;
                const need = reach + actorFoot(o.id) + 0.05;
                if (dx < need - 1e-9) {
                  add(`${sp}/actions/${k}`, `actor "${actorId}" pointing ${action.dir} would reach into actor "${o.id}": the arm spans ${r(reach)} and "${o.id}" stands only ${r(dx)} away on that side (needs ${r(need)}). Move "${o.id}" to the other side or farther away, or point up/sky instead.`);
                }
              }
            }
          });
        }
        sceneTexts.push({ index: i, texts });
      });

      // format-specific rules
      if (ctx.format === "riddle") {
        if (pauseCount !== 1) add("/scenes", `a riddle must contain exactly one silent pause scene with "pause": 4 (found ${pauseCount}).`);
        if (revealSceneCount !== 1) add("/scenes", `a riddle must contain exactly one reveal scene with "reveal" (found ${revealSceneCount}).`);
        else if (revealSceneIndex !== scenes.length - 1) add("/scenes", `the reveal must be in the last scene (found at /scenes/${revealSceneIndex}, last is /scenes/${scenes.length - 1}).`);
        if (revealSceneIndex >= 0 && isObj(scenes[revealSceneIndex]) && "pause" in scenes[revealSceneIndex]) {
          add(`/scenes/${revealSceneIndex}`, "the reveal scene must be spoken, not a pause.");
        }
        if (totalSpokenWords < LIMITS.riddleSpokenWordsMin || totalSpokenWords > LIMITS.riddleSpokenWordsMax) {
          add("/scenes", `a riddle needs ${LIMITS.riddleSpokenWordsMin}-${LIMITS.riddleSpokenWordsMax} spoken words in total so it lasts about 20-35 seconds (got ${totalSpokenWords}).`);
        }
        // answer secrecy before the reveal (match the core word too: "a shadow" -> "shadow")
        if (ctx.answer) {
          const secret = ctx.answerCore || ctx.answer;
          const checkSecret = (str, ptr) => {
            if (String(str).toLowerCase().includes(secret)) {
              add(ptr, `reveals the answer "${input.answer}" before the reveal. Do not speak or show the answer word before the last scene.`);
            }
          };
          if (typeof input.title === "string") checkSecret(input.title, "/title");
          for (const st of sceneTexts) {
            if (st.index >= revealSceneIndex && revealSceneIndex >= 0) continue;
            for (const it of st.texts) checkSecret(it.text, it.ptr);
          }
          // the reveal banner has to actually name the answer
          const rvScene = revealSceneIndex >= 0 ? scenes[revealSceneIndex] : null;
          if (isObj(rvScene) && typeof rvScene.reveal === "string" && !rvScene.reveal.trim().toLowerCase().includes(secret)) {
            add(`/scenes/${revealSceneIndex}/reveal`, `the reveal banner must contain the answer word "${secret}" (case-insensitive), e.g. "${String(input.answer).toUpperCase()}".`);
          }
        }
      } else if (ctx.format === "fable") {
        if (totalSpokenWords < LIMITS.fableSpokenWordsMin || totalSpokenWords > LIMITS.fableSpokenWordsMax) {
          add("/scenes", `a fable needs ${LIMITS.fableSpokenWordsMin}-${LIMITS.fableSpokenWordsMax} spoken words in total so it lasts about 35-60 seconds (got ${totalSpokenWords}).`);
        }
        if (revealSceneCount > 1) add("/scenes", `a fable may contain at most one reveal scene (found ${revealSceneCount}).`);
      }
    }
  }

  return errors;
}

// ---------- CLI ----------
function isDirectRun() {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  const a = path.resolve(self), b = path.resolve(process.argv[1]);
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  }
}

if (isDirectRun()) {
  const args = process.argv.slice(2);
  const jsonMode = args.includes("--json");
  const file = args.find((a) => !a.startsWith("--"));
  if (!file) {
    console.error("Usage: node tools/validate-story.mjs <story.json> [--json]");
    process.exit(2);
  }
  let data;
  let parseError = null;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    parseError = e.message;
  }
  const errors = parseError ? [{ pointer: "/", message: `not valid JSON: ${parseError}` }] : validateStory(data);
  if (jsonMode) {
    console.log(JSON.stringify({ file, ok: errors.length === 0, errorCount: errors.length, errors }, null, 2));
  } else if (errors.length) {
    console.error(`Story validation FAILED for ${file} (${errors.length} error${errors.length === 1 ? "" : "s"}):`);
    for (const e of errors) console.error(`- ${e.pointer}: ${e.message}`);
  } else {
    console.log(`Story validation passed: ${file} ("${data.title}", ${data.format}, ${data.scenes.length} scenes, voice ${data.voice})`);
  }
  process.exit(errors.length ? 1 : 0);
}
