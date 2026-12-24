#!/usr/bin/env node
// Scene JSON validator for templates/explainer2d.
// Structure mirrors templates/explainer2d/schema.json; the extra semantic rules
// (unique ids, references, grid spacing, ASCII English, labelled-flow cap) are
// enforced here and documented in docs/schema.md.
//
// Usage: node tools/validate-scene.mjs <scene.json> [--json]
// Exit 0 on success, 1 on any error (plain-language list: "<pointer>: <message>").

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const VOICES = ["en-US-ChristopherNeural", "en-US-AriaNeural"];
export const ACTOR_TYPES = [
  "client", "server", "load_balancer", "router", "cache", "database", "record",
  "person", "phone", "cloud", "lock", "key", "shield", "packet", "magnifier",
];
export const FLOW_PAYLOADS = ["plain", "encrypted"];
export const LIMITS = {
  scenesMin: 3,
  scenesMax: 10,
  titleMax: 80,
  sceneTitleMax: 28,
  narrationWordsMin: 4,
  narrationWordsMax: 60,
  actorsMax: 5,
  actorLabelMax: 20,
  flowLabelMax: 16,
  flowLabelsPerSceneMax: 3,
  flowsPerSceneMax: 8,
  minGridDistance: 0.3,
  idMax: 24,
};
const MARKUP = ["<", ">", "{", "}", "`"];
const ROOT_KEYS = ["title", "voice", "scenes"];
const SCENE_KEYS = ["narration", "title", "actors", "flows", "highlight", "camera"];
const ACTOR_KEYS = ["id", "type", "x", "y", "label"];
const FLOW_KEYS = ["from", "to", "at", "label", "both", "payload"];
const CAMERA_KEYS = ["focus"];
const NARRATION_ALLOWED = /^[A-Za-z0-9 .,;:!?'"()\-]+$/;
const ID_RE = /^[a-z][a-z0-9_]*$/;

const esc = (k) => String(k).replace(/~/g, "~0").replace(/\//g, "~1");
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const typeName = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

function checkMarkupAndPrintable(str, ptr, add) {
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

export function validateScene(input) {
  const errors = [];
  const add = (pointer, message) => errors.push({ pointer, message });

  if (!isObj(input)) {
    add("/", `the scene file must be a JSON object with "title", "voice" and "scenes" (got ${typeName(input)}).`);
    return errors;
  }
  checkUnknownKeys(input, ROOT_KEYS, "", add);
  checkRequired(input, ROOT_KEYS, "", add);

  // ----- title -----
  if ("title" in input) {
    if (typeof input.title !== "string") add("/title", `must be a string (got ${typeName(input.title)}).`);
    else {
      const t = input.title;
      if (!t.trim()) add("/title", "must not be empty.");
      if (t.length > LIMITS.titleMax) add("/title", `must be at most ${LIMITS.titleMax} characters (got ${t.length}).`);
      checkMarkupAndPrintable(t, "/title", add);
      if (!/[A-Za-z]/.test(t)) add("/title", "must contain English letters.");
    }
  }

  // ----- voice -----
  if ("voice" in input) {
    if (typeof input.voice !== "string") add("/voice", `must be a string (got ${typeName(input.voice)}).`);
    else if (!VOICES.includes(input.voice)) add("/voice", `must be one of ${VOICES.map((v) => `"${v}"`).join(" or ")} (got "${input.voice}").`);
  }

  // ----- scenes -----
  if ("scenes" in input) {
    if (!Array.isArray(input.scenes)) {
      add("/scenes", `must be an array of scenes (got ${typeName(input.scenes)}).`);
    } else {
      const scenes = input.scenes;
      if (scenes.length < LIMITS.scenesMin || scenes.length > LIMITS.scenesMax) {
        add("/scenes", `must contain between ${LIMITS.scenesMin} and ${LIMITS.scenesMax} scenes (got ${scenes.length}).`);
      }
      scenes.forEach((scene, i) => validateSceneItem(scene, `/scenes/${i}`, add));
    }
  }
  return errors;
}

function validateSceneItem(scene, ptr, add) {
  if (!isObj(scene)) {
    add(ptr, `must be an object (got ${typeName(scene)}).`);
    return;
  }
  checkUnknownKeys(scene, SCENE_KEYS, ptr, add);
  checkRequired(scene, ["narration", "title", "actors"], ptr, add);

  // narration
  if ("narration" in scene) {
    const n = scene.narration;
    if (typeof n !== "string") add(`${ptr}/narration`, `must be a string (got ${typeName(n)}).`);
    else {
      const np = `${ptr}/narration`;
      const trimmed = n.trim();
      if (!trimmed) add(np, "must not be empty: write 4 to 60 words of English narration.");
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
    }
  }

  // scene title
  if ("title" in scene) {
    const t = scene.title;
    if (typeof t !== "string") add(`${ptr}/title`, `must be a string (got ${typeName(t)}).`);
    else {
      const tp = `${ptr}/title`;
      if (!t.trim()) add(tp, "must not be empty.");
      if (t.length > LIMITS.sceneTitleMax) add(tp, `must be at most ${LIMITS.sceneTitleMax} characters (got ${t.length}).`);
      checkMarkupAndPrintable(t, tp, add);
    }
  }

  // actors
  const actors = Array.isArray(scene.actors) ? scene.actors : null;
  const actorMap = new Map(); // id -> {x,y,ptr,index}
  if ("actors" in scene) {
    if (!Array.isArray(scene.actors)) {
      add(`${ptr}/actors`, `must be an array of actors (got ${typeName(scene.actors)}).`);
    } else if (scene.actors.length === 0) {
      add(`${ptr}/actors`, "scene is empty: add at least 1 actor.");
    } else if (scene.actors.length > LIMITS.actorsMax) {
      add(`${ptr}/actors`, `too many actors: ${LIMITS.actorsMax} is the maximum per scene (got ${scene.actors.length}).`);
    }
  }
  actors?.forEach((actor, j) => {
    const ap = `${ptr}/actors/${j}`;
    if (!isObj(actor)) {
      add(ap, `must be an object (got ${typeName(actor)}).`);
      return;
    }
    checkUnknownKeys(actor, ACTOR_KEYS, ap, add);
    checkRequired(actor, ACTOR_KEYS, ap, add);
    if ("id" in actor) {
      if (typeof actor.id !== "string") add(`${ap}/id`, `must be a string (got ${typeName(actor.id)}).`);
      else if (!ID_RE.test(actor.id) || actor.id.length > LIMITS.idMax) {
        add(`${ap}/id`, `must be ${LIMITS.idMax} characters or fewer of lowercase letters, digits and underscores, starting with a letter (got "${actor.id}").`);
      } else if (actorMap.has(actor.id)) {
        add(`${ap}/id`, `duplicate actor id "${actor.id}": actor ids must be unique within a scene (already used at ${actorMap.get(actor.id).ptr}/id).`);
      }
    }
    if ("type" in actor) {
      if (typeof actor.type !== "string") add(`${ap}/type`, `must be a string (got ${typeName(actor.type)}).`);
      else if (!ACTOR_TYPES.includes(actor.type)) {
        add(`${ap}/type`, `unknown actor type "${actor.type}". Allowed types: ${ACTOR_TYPES.join(", ")}.`);
      }
    }
    for (const axis of ["x", "y"]) {
      if (axis in actor) {
        const v = actor[axis];
        if (typeof v !== "number" || !Number.isFinite(v)) add(`${ap}/${axis}`, `must be a number between 0 and 1 (got ${typeName(v)}).`);
        else if (v < 0 || v > 1) add(`${ap}/${axis}`, `must be between 0 and 1 on the grid (got ${v}).`);
      }
    }
    if ("label" in actor) {
      if (typeof actor.label !== "string") add(`${ap}/label`, `must be a string (got ${typeName(actor.label)}).`);
      else {
        if (!actor.label.trim()) add(`${ap}/label`, "must not be empty.");
        if (actor.label.length > LIMITS.actorLabelMax) add(`${ap}/label`, `must be at most ${LIMITS.actorLabelMax} characters (got ${actor.label.length}).`);
        checkMarkupAndPrintable(actor.label, `${ap}/label`, add);
      }
    }
    // register for cross checks even if some fields were invalid
    if (isObj(actor) && typeof actor.id === "string" && ID_RE.test(actor.id) && actor.id.length <= LIMITS.idMax && !actorMap.has(actor.id)) {
      actorMap.set(actor.id, { x: actor.x, y: actor.y, ptr: ap, index: j });
    }
  });

  // grid spacing
  if (actors && actors.length <= LIMITS.actorsMax) {
    for (let a = 0; a < actors.length; a++) {
      for (let b = a + 1; b < actors.length; b++) {
        const A = actors[a], B = actors[b];
        if (!isObj(A) || !isObj(B)) continue;
        if (typeof A.x !== "number" || typeof A.y !== "number" || typeof B.x !== "number" || typeof B.y !== "number") continue;
        const dist = Math.hypot(A.x - B.x, A.y - B.y);
        if (dist < LIMITS.minGridDistance) {
          add(
            `${ptr}/actors/${b}`,
            `actor "${B.id}" is too close to actor "${A.id}" (grid distance ${dist.toFixed(2)}, minimum is ${LIMITS.minGridDistance.toFixed(2)}). Move one of them farther apart.`
          );
        }
      }
    }
  }

  const knownIds = () => [...actorMap.keys()].map((s) => `"${s}"`).join(", ") || "(none)";

  // flows
  let labelledFlows = 0;
  if ("flows" in scene) {
    if (!Array.isArray(scene.flows)) {
      add(`${ptr}/flows`, `must be an array of flows (got ${typeName(scene.flows)}).`);
    } else {
      if (scene.flows.length > LIMITS.flowsPerSceneMax) {
        add(`${ptr}/flows`, `at most ${LIMITS.flowsPerSceneMax} flows per scene (got ${scene.flows.length}).`);
      }
      scene.flows.forEach((flow, k) => {
        const fp = `${ptr}/flows/${k}`;
        if (!isObj(flow)) {
          add(fp, `must be an object (got ${typeName(flow)}).`);
          return;
        }
        checkUnknownKeys(flow, FLOW_KEYS, fp, add);
        checkRequired(flow, ["from", "to", "at"], fp, add);
        for (const end of ["from", "to"]) {
          if (!(end in flow)) continue;
          const id = flow[end];
          if (typeof id !== "string") add(`${fp}/${end}`, `must be an actor id string (got ${typeName(id)}).`);
          else if (!actorMap.has(id)) add(`${fp}/${end}`, `references unknown actor "${id}". Known actors in this scene: ${knownIds()}.`);
        }
        if (typeof flow.from === "string" && flow.from === flow.to) {
          add(`${fp}/to`, `flow must go from one actor to a different actor (both are "${flow.from}").`);
        }
        if ("at" in flow) {
          const at = flow.at;
          if (typeof at !== "number" || !Number.isFinite(at)) add(`${fp}/at`, `must be a number between 0 and 1 (got ${typeName(at)}).`);
          else if (at < 0 || at > 1) add(`${fp}/at`, `must be between 0 and 1: the fraction of the scene where the packet starts (got ${at}).`);
        }
        if ("label" in flow) {
          const lb = flow.label;
          if (typeof lb !== "string") add(`${fp}/label`, `must be a string (got ${typeName(lb)}).`);
          else {
            if (!lb.trim()) add(`${fp}/label`, "must not be empty when present. Remove the key for an unlabelled flow.");
            if (lb.length > LIMITS.flowLabelMax) add(`${fp}/label`, `must be at most ${LIMITS.flowLabelMax} characters (got ${lb.length}).`);
            if (lb.trim()) {
              labelledFlows += 1;
              if (labelledFlows > LIMITS.flowLabelsPerSceneMax) {
                add(`${fp}/label`, `too many flow labels: at most ${LIMITS.flowLabelsPerSceneMax} labelled flows are allowed per scene (this is label number ${labelledFlows}).`);
              }
            }
            checkMarkupAndPrintable(lb, `${fp}/label`, add);
          }
        }
        if ("both" in flow) {
          if (typeof flow.both !== "boolean") add(`${fp}/both`, `must be true or false (got ${typeName(flow.both)}). Use "both": true for a two-way arrow.`);
        }
        if ("payload" in flow) {
          const pl = flow.payload;
          if (typeof pl !== "string") add(`${fp}/payload`, `must be a string (got ${typeName(pl)}).`);
          else if (!FLOW_PAYLOADS.includes(pl)) {
            add(`${fp}/payload`, `unknown payload "${pl}". Allowed payloads: ${FLOW_PAYLOADS.join(", ")}. Omit the key for a normal plain flow.`);
          }
        }
      });
    }
  }

  // highlight
  if ("highlight" in scene) {
    const h = scene.highlight;
    if (!Array.isArray(h)) add(`${ptr}/highlight`, `must be an array of actor ids (got ${typeName(h)}).`);
    else {
      const seen = new Set();
      h.forEach((id, k) => {
        const hp = `${ptr}/highlight/${k}`;
        if (typeof id !== "string") add(hp, `must be an actor id string (got ${typeName(id)}).`);
        else if (!actorMap.has(id)) add(hp, `references unknown actor "${id}". Known actors in this scene: ${knownIds()}.`);
        else if (seen.has(id)) add(hp, `lists actor "${id}" more than once.`);
        else seen.add(id);
      });
    }
  }

  // camera
  if ("camera" in scene) {
    const cam = scene.camera;
    if (!isObj(cam)) add(`${ptr}/camera`, `must be an object like { "focus": "<actor id>" } or { "focus": null } (got ${typeName(cam)}).`);
    else {
      checkUnknownKeys(cam, CAMERA_KEYS, `${ptr}/camera`, add);
      if (!("focus" in cam)) add(`${ptr}/camera`, 'missing required key "focus". Use null for no focus.');
      else if (cam.focus !== null) {
        if (typeof cam.focus !== "string") add(`${ptr}/camera/focus`, `must be an actor id or null (got ${typeName(cam.focus)}).`);
        else if (!actorMap.has(cam.focus)) add(`${ptr}/camera/focus`, `references unknown actor "${cam.focus}". Known actors in this scene: ${knownIds()}.`);
      }
    }
  }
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
    console.error("Usage: node tools/validate-scene.mjs <scene.json> [--json]");
    process.exit(2);
  }
  let data;
  let parseError = null;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    parseError = e.message;
  }
  const errors = parseError ? [{ pointer: "/", message: `not valid JSON: ${parseError}` }] : validateScene(data);
  if (jsonMode) {
    console.log(JSON.stringify({ file, ok: errors.length === 0, errorCount: errors.length, errors }, null, 2));
  } else if (errors.length) {
    console.error(`Scene validation FAILED for ${file} (${errors.length} error${errors.length === 1 ? "" : "s"}):`);
    for (const e of errors) console.error(`- ${e.pointer}: ${e.message}`);
  } else {
    console.log(`Scene validation passed: ${file} ("${data.title}", ${data.scenes.length} scenes, voice ${data.voice})`);
  }
  process.exit(errors.length ? 1 : 0);
}
