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

// ------------------------------------------------------------------ 3. Stage C: fable example + extended vocabulary
console.log("Stage C vocabulary");
{
  const fable = load("examples/fable-snow-key.json");
  const errors = validateStory(fable);
  if (errors.length) console.error(text(errors));
  check(errors.length === 0, `examples/fable-snow-key.json passes (${errors.length} error(s))`);
  check(fable.format === "fable" && !("answer" in fable), "fable has no answer key");
  check(fable.scenes.length === 6, "fable has 6 scenes (6-beat template)");
  const kinds = new Set(fable.cast.map((c) => c.kind));
  check(["fox", "owl", "bird"].every((k) => kinds.has(k)), "fable casts fox, owl and bird");
  const looks = new Set(fable.scenes.map((s) => s.look));
  check(looks.has("forest-night") && looks.has("snow-dawn"), "fable uses forest-night and snow-dawn");
  const shots = new Set(fable.scenes.map((s) => s.shot));
  check(["wide", "push_in", "close", "orbit", "follow"].every((k) => shots.has(k)), "fable uses all 5 shots");
  const actions = new Set(fable.scenes.flatMap((s) => (s.actions || []).map((a) => a.action)));
  check(["walk_to", "point", "jump", "appear", "turn", "fall", "vanish", "grow"].every((k) => actions.has(k)), "fable uses all 8 actions");
  const props = new Set(fable.scenes.flatMap((s) => (s.props || []).map((p) => p.type)));
  const allProps = ["tree", "bush", "rock", "sign", "field", "chest", "key", "lantern", "door", "hat"];
  check(allProps.every((k) => props.has(k)), "fable uses all 10 props");
  check(fable.cast.some((c) => c.voice) && new Set(fable.cast.map((c) => c.voice)).size >= 2, "fable gives cast members their own voices");
  check(fable.scenes.some((s) => s.speaker), "fable uses speaker to pick per-character voices");

  const clone = (o) => JSON.parse(JSON.stringify(o));
  const expectErr = (label, story, needle) => {
    const errs = validateStory(story).map((e) => `${e.pointer}: ${e.message}`).join("\n");
    check(errs.includes(needle), `${label}: reports "${needle}"`);
  };

  // stage C action keys
  {
    const s = clone(fable);
    s.scenes[1].actions = [
      { actor: "red", action: "turn", at: 0.1, dur: 0.2, to: "sideways" },
      { actor: "red", action: "turn", at: 0.1, dur: 0.2, dir: "left" },
      { actor: "red", action: "fall", at: 0.1, dur: 0.2, dir: "up" },
      { actor: "red", action: "fall", at: 0.1, dur: 0.2, x: 0.2 },
      { actor: "red", action: "grow", at: 0.1, dur: 0.2, scale: 3 },
      { actor: "red", action: "vanish", at: 0.1, dur: 0.2, scale: 1.2 },
      { actor: "red", action: "fall", at: 0.1, dur: 0.2, to: "front" },
    ];
    expectErr("turn bad target", s, '/scenes/1/actions/0/to: unknown turn target "sideways". Allowed: left, right, front.');
    expectErr("turn with dir", s, "/scenes/1/actions/1/dir: turn does not use dir.");
    expectErr("fall bad dir", s, '/scenes/1/actions/2/dir: fall dir must be "left" or "right" (got "up").');
    expectErr("fall with x", s, "/scenes/1/actions/3/x: fall does not use x.");
    expectErr("grow scale range", s, "/scenes/1/actions/4/scale: grow scale multiplier must be between 1.1 and 2.2 (got 3).");
    expectErr("vanish with scale", s, "/scenes/1/actions/5/scale: vanish does not use scale.");
    expectErr("fall with to", s, "/scenes/1/actions/6/to: fall does not use to.");
  }

  // close shot rules
  {
    const s = clone(fable);
    s.scenes[3].actors = [
      { id: "pip", x: -0.2, z: 0, facing: "right" },
      { id: "red", x: 0.25, z: 0, facing: "left" },
      { id: "hazel", x: 0.0, z: -0.4, facing: "front" },
    ];
    s.scenes[3].actions = [];
    expectErr("close shot too many actors", s, "/scenes/3/actors: a close shot is a tight close-up: at most 2 actors fit in the frame (got 3).");

    const s2 = clone(fable);
    s2.scenes[3].actors = [{ id: "pip", x: 0.5, z: 0, facing: "right" }];
    s2.scenes[3].actions = [];
    s2.cast.find((c) => c.id === "pip").scale = 1.3;
    expectErr("close shot x limit", s2, 'a close shot frames the stage tightly: actor "pip" at x=0.5 would leave the 9:16 frame. Keep actor x between -0.4 and 0.4 in close scenes.');
    expectErr("close shot scale limit", s2, 'a close shot is zoomed in: actor "pip" has scale 1.3, which would crop the head. Use a cast scale of at most 1.1 for close-up scenes.');

    const s3 = clone(fable);
    s3.scenes[3].actions = [{ actor: "pip", action: "point", at: 0.2, dur: 0.2, dir: "right" }];
    s3.scenes[3].actors = [{ id: "pip", x: 0.2, z: 0, facing: "front" }];
    expectErr("close shot point reach (side)", s3, 'actor "pip" cannot point right in a close shot at scale 1.1: the arm would leave the 9:16 frame. Lower the cast scale or use another shot.');

    // close shot, manageable scale: pointing up fits near the centre, not at |x| > 0.305
    const s3b = clone(fable);
    s3b.cast.find((c) => c.id === "red").scale = 0.9;
    s3b.scenes[3].actors = [{ id: "red", x: 0.3, z: -0.1, facing: "front" }];
    s3b.scenes[3].actions = [{ actor: "red", action: "point", at: 0.2, dur: 0.2, dir: "up" }];
    const s3bErrs = validateStory(s3b);
    if (s3bErrs.length) console.error(text(s3bErrs));
    check(s3bErrs.length === 0, "close shot: pointing up at x=0.3 with cast scale 0.9 is accepted");
    const s3c = clone(s3b);
    s3c.scenes[3].actors[0].x = 0.38;
    expectErr("close shot point reach (limit)", s3c, 'actor "red" at x=0.38 cannot point up (close shot): the arm would leave the 9:16 frame. Keep the actor within x=-0.305 to 0.305 (or walk it closer first).');
  }

  // orbit + follow rules
  {
    const s = clone(fable);
    s.scenes[5].actors = [{ id: "red", x: 1.0, z: 0, facing: "right" }];
    s.scenes[5].actions = [];
    s.scenes[5].props = [{ type: "lantern", x: 1.0, z: -1.5, scale: 1.0 }];
    expectErr("orbit shot x limit", s, 'an orbit shot frames the stage tightly: actor "red" at x=1 would leave the 9:16 frame. Keep actor x between -0.85 and 0.85 in orbit scenes.');

    const s2 = clone(fable);
    s2.scenes[5].shot = "follow";
    s2.scenes[5].actions = [];
    s2.scenes[5].actors = [{ id: "red", x: 1.2, z: 0, facing: "right" }];
    s2.scenes[5].props = [{ type: "lantern", x: 1.2, z: -1.5, scale: 1.0 }];
    expectErr("follow shot x limit", s2, 'a follow shot frames the stage tightly: actor "red" at x=1.2 would leave the 9:16 frame. Keep actor x between -1.1 and 1.1 in follow scenes.');

    const s2b = clone(fable);
    s2b.scenes[5].shot = "follow";
    expectErr("follow shot single actor", s2b, "/scenes/5/actors: a follow shot tracks a single walking actor: only 1 actor fits in the frame (got 2). Remove the extra actors or use another shot.");

    const s3 = clone(fable);
    s3.scenes[5].shot = "follow";
    s3.scenes[5].actions = [{ actor: "red", action: "point", at: 0.2, dur: 0.2, dir: "right" }];
    s3.scenes[5].actors = [{ id: "red", x: 1.0, z: 0, facing: "right" }];
    s3.scenes[5].props = [{ type: "lantern", x: 1.0, z: -1.5, scale: 1.0 }];
    check(validateStory(s3).length === 0, "follow shot tracks the first actor: pointing right at x=1.0 is allowed (a static shot would reject it)");

    // fall is auto-framed in wide / push_in / orbit / follow, but rejected in a close-up
    const s5 = clone(fable);
    s5.scenes[3].actions = [{ actor: "pip", action: "fall", at: 0.2, dur: 0.3, dir: "right" }];
    expectErr("fall in close shot", s5, "/scenes/3/actions/0: fall cannot be shown in a close shot: the actor topples out of the tight frame. Use a wide, push_in, orbit or follow shot.");
    const s6 = clone(fable);
    s6.scenes[1].actions = [{ actor: "red", action: "fall", at: 0.2, dur: 0.3, dir: "left" }];
    s6.scenes[1].actors = [{ id: "red", x: 0.7, z: 0, facing: "front" }];
    check(validateStory(s6).length === 0, "fall left from x=0.7 in a push_in scene is accepted (camera composes around the fallen body)");

    const s4 = clone(fable);
    s4.scenes[5].shot = "follow";
    s4.scenes[5].actions = [{ actor: "red", action: "walk_to", at: 0.1, dur: 0.4, x: 1.15 }];
    s4.scenes[5].actors = [{ id: "red", x: 0.2, z: 0, facing: "right" }];
    s4.scenes[5].props = [{ type: "lantern", x: 1.15, z: -1.5, scale: 1.0 }];
    expectErr("follow walk_to limit", s4, "/scenes/5/actions/0/x: a follow shot frames the stage tightly: the walk_to destination must be between -1.1 and 1.1 (got 1.15).");
  }

  // overlap-safe spacing (footprint aware: actors, props, walk paths, fall paths)
  {
    const s = clone(fable);
    s.scenes[4].props[0].x = 0.4; // chest 0.53 from the actor at (0, 0)
    expectErr("chest too close to actor", s, '/scenes/4/props/0: prop "chest" is too close to actor "red" (distance 0.53, minimum 0.98). Move the prop farther away so it does not overlap or block the character.');
    const s2 = clone(fable);
    s2.scenes[5].props.push({ type: "rock", x: 1.45, z: -0.9, scale: 0.9 }); // on top of the hat at (1.45, -0.75)
    expectErr("prop too close to prop", s2, '/scenes/5/props/7: prop "rock" is too close to prop "hat" at /scenes/5/props/1 (distance 0.15, minimum 1.246). Move them farther apart so they do not overlap.');
    const s3 = clone(fable);
    s3.scenes[0].actions[0].x = 0.2; // walks up to the chest at (0.65, 0.2)
    expectErr("walk into prop", s3, '/scenes/0/actions/0/x: actor "red" would walk too close to prop "chest" at /scenes/0/props/2 (closest distance 0.49 along the walk, minimum 0.98). Choose a walk_to destination whose path stays clear of the prop, or move the prop.');
    const s4 = clone(fable);
    s4.scenes[1].actions[1].dir = "left";
    s4.scenes[1].props[2].z = -0.6; // rock lies in the path of the leftward fall
    expectErr("fall into prop", s4, '/scenes/1/actions/1: actor "red" would topple into prop "rock" at /scenes/1/props/2 (closest distance 0.60 from the fallen body, minimum 1.152). Move the prop out of the fall path or make the actor fall the other way.');
    const s4b = clone(fable);
    const pi = s4b.scenes[5].actions.findIndex((a) => a.action === "point");
    s4b.scenes[5].actions[pi].dir = "left"; // hazel (0.36) points left at red (-0.6), 0.96 away
    expectErr("point into actor", s4b, `/scenes/5/actions/${pi}: actor "hazel" pointing left would reach into actor "red": the arm spans 0.9 and "red" stands only 0.96 away on that side (needs 1.33). Move "red" to the other side or farther away, or point up/sky instead.`);
    const s5 = clone(fable);
    s5.scenes[5].actors[1].x = -0.1;
    expectErr("actors too close", s5, '/scenes/5/actors/1: actor "hazel" is too close to actor "red" (distance 0.50, minimum 0.922). Move them farther apart.');
  }

  // a point holds until at + dur: no walk_to or turn may start while it is in progress,
  // and a point may not start while a turn is in progress
  {
    const s = clone(fable); // scene 4: point 0.12+0.32, turn 0.5+0.2
    s.scenes[4].actions[1].at = 0.3;
    expectErr("turn starts during point", s, '/scenes/4/actions/1/at: actor "red" starts turning at 0.3 while a point (actions/0) is still in progress (it ends at 0.44). Start the turn at or after the point ends.');
    const s2 = clone(fable);
    s2.scenes[4].actions[0].at = 0.52;
    s2.scenes[4].actions[0].dur = 0.2;
    expectErr("point starts during turn", s2, '/scenes/4/actions/0/at: actor "red" starts pointing while a turn is still in progress. End the turn (at + dur) at or before the point\'s "at".');
    const s3 = clone(load("examples/riddle-night-watcher.json"));
    s3.scenes[1].actions.push({ actor: "mira", action: "walk_to", at: 0.6, dur: 0.2, x: -0.2 });
    expectErr("walk starts during point", s3, '/scenes/1/actions/2/at: actor "mira" starts walking at 0.6 while a point (actions/1) is still in progress (it ends at 1). Start the walk_to at or after the point ends.');
  }

  // riddle reveal must contain the answer + core-word secrecy
  {
    const s = clone(load("examples/riddle-night-watcher.json"));
    const last = s.scenes.length - 1;
    s.scenes[last].reveal = "SOMETHING QUIET";
    expectErr("reveal missing answer word", s, `/scenes/${last}/reveal: the reveal banner must contain the answer word "shadow" (case-insensitive), e.g. "A SHADOW".`);

    const s2 = clone(load("examples/riddle-night-watcher.json"));
    s2.scenes[0].narration = s2.scenes[0].narration + " Its shadow stretches long.";
    expectErr("core answer word leaks", s2, '/scenes/0/narration: reveals the answer "a shadow" before the reveal. Do not speak or show the answer word before the last scene.');
  }
}

if (failed) {
  console.error(`\nVALIDATOR TESTS FAILED: ${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nVALIDATOR TESTS PASSED: all checks green");
