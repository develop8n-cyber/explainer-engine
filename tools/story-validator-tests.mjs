#!/usr/bin/env node
/**
 * tests for tools/validate-story.mjs
 *
 *   node tools/story-validator-tests.mjs
 *
 * 1. The shipped riddle example must pass with zero errors.
 * 2. Three deliberately broken JSON files must fail, each with the exact
 *    diagnostics listed below (so a validator change cannot silently stop
 *    catching unknown keys, bad references or broken story rules).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const { validateStory, VOICES, DEFAULTS } = await import(pathToFileURL(path.join(ROOT, "tools/validate-story.mjs")).href);

let failed = 0;
const check = (cond, msg) => {
  if (cond) {
    console.log(`  ok   ${msg}`);
  } else {
    failed++;
    console.error(`  FAIL ${msg}`);
  }
};
const load = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
const text = (errors) => errors.map((e) => `${e.pointer}: ${e.message}`).join("\n");

// ------------------------------------------------------------------ 0. voice list
console.log("voice list");
{
  const voices = VOICES.slice().sort();
  check(voices.length === 48 && new Set(voices).size === 48, `48 unique verified voices (got ${voices.length}, ${new Set(voices).size} unique)`);
  for (const must of ["en-GB-RyanNeural", "en-GB-SoniaNeural", "en-GB-ThomasNeural", "en-GB-MaisieNeural", "en-US-GuyNeural", "en-US-JennyNeural", "en-US-AriaNeural", "en-US-AnaNeural"]) {
    check(VOICES.includes(must), `named candidate ${must} is allowed`);
  }
  check(DEFAULTS.riddle === "en-GB-RyanNeural" && DEFAULTS.fable === "en-US-GuyNeural", "defaults: riddle en-GB-RyanNeural, fable en-US-GuyNeural");
}

// ------------------------------------------------------------------ 1. good example
console.log("examples/riddle-night-watcher.json");
{
  const story = load("examples/riddle-night-watcher.json");
  const errors = validateStory(story);
  if (errors.length) console.error(text(errors));
  check(errors.length === 0, `example passes (${errors.length} error(s))`);
  check(story.scenes.filter((s) => s.pause).length === 1, "example has exactly one silent pause scene");
  check(story.scenes.filter((s) => s.reveal).length === 1, "example has exactly one reveal scene");
  const spoken = story.scenes.filter((s) => s.narration && !s.reveal).map((s) => s.narration).join(" ");
  check(!spoken.toLowerCase().includes(story.answer.toLowerCase()), "example never speaks the answer before the reveal");
}

// ------------------------------------------------------------------ 2. broken inputs
const badCases = [
  {
    file: "tests/story-bad-unknown-key.json",
    expect: [
      '/mood: unknown key "mood"',
      "/version: must be 1 (got 2).",
      '/cast/0/hat: unknown key "hat"',
      '/cast/0/kind: unknown character kind "robot"',
      '/cast/1/id: duplicate cast id "mira"',
      '/cast/1/color: unknown colour "chartreuse"',
      '/scenes/0/extra: unknown key "extra"',
      '/scenes/0/look: unknown look "desert-noon"',
      '/scenes/0/shot: unknown shot "dolly_zoom"',
      "a riddle must contain exactly one silent pause scene",
      "a riddle needs 28-70 spoken words",
    ],
  },
  {
    file: "tests/story-bad-references.json",
    expect: [
      '/voice: unknown voice "en-US-NobodyNeural"',
      "/cast/0/scale: must be between 0.45 and 1.4 (got 0.2).",
      '/cast/0/voice: unknown voice "en-US-FakeNeural"',
      '/scenes/0/actors/1/id: references unknown cast member "owl"',
      'actor "owl" is too close to actor "fox"',
      '/scenes/0/props/0/type: unknown prop type "lamp"',
      '/scenes/0/actions/0/actor: references actor "nobody" which is not placed in this scene',
      '/scenes/0/actions/0/x: walk_to needs a destination "x"',
      '/scenes/0/actions/1/dir: point needs a direction "dir"',
      '/scenes/1: missing required key "shot"',
      '/scenes/1/speaker: references unknown cast member "owl"',
      "a fable needs 85-165 spoken words",
    ],
  },
  {
    file: "tests/story-bad-rules.json",
    expect: [
      '/scenes/0/title: contains forbidden word "fight"',
      '/scenes/0/narration: contains forbidden word "kill"',
      'narrates action "fly" that the characters cannot show on screen',
      'actor "owl" is too close to actor "fox"',
      "a push_in scene is zoomed in: actor \"fox\" at x=1.15 would leave the 9:16 frame",
      'prop "rock" is too close to actor "fox"',
      '/scenes/0/actions/2/action: unknown action "dance"',
      "action runs past the end of the scene: at 0.9 + dur 0.3 = 1.2 (must be <= 1).",
      'actor "fox" at x=1.15 cannot point left (push_in shot): the arm would leave the 9:16 frame',
      "the walk_to destination must be between -0.9 and 0.9 (got 1.1)",
      "/scenes/1/pause: must be between 2 and 10 seconds (got 1.5).",
      "/scenes/1/narration: a pause scene is silent",
      "/scenes/1/actions: a pause scene is a silent hold with only subtle idle motion",
      'a riddle must contain exactly one reveal scene with "reveal" (found 0).',
      '/title: reveals the answer "moon" before the reveal',
      '/scenes/0/narration: reveals the answer "moon" before the reveal',
      '/scenes/2/narration: reveals the answer "moon" before the reveal',
    ],
  },
];

for (const { file, expect } of badCases) {
  console.log(file);
  const story = load(file);
  const errors = validateStory(story);
  const body = text(errors);
  check(errors.length >= expect.length, `fails with ${errors.length} error(s) (expected at least ${expect.length})`);
  for (const needle of expect) {
    check(body.includes(needle), `reports: ${needle}`);
  }
}

if (failed) {
  console.error(`\nVALIDATOR TESTS FAILED: ${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nVALIDATOR TESTS PASSED: all checks green");
