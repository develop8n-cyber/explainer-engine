#!/usr/bin/env node
// Bad-input tests for tools/validate-scene.mjs.
// Every file listed here is deliberately broken; the validator MUST exit 1
// and report each expected message (plain-language, with the JSON pointer).
//
// Usage: node tests/run-validator-tests.mjs

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VALIDATOR = path.join(ROOT, "tools", "validate-scene.mjs");

const CASES = [
  {
    file: "tests/bad-unknown-key.json",
    expect: [
      "/fps: unknown key",
      "/scenes/0/actors/0/color: unknown key",
      '/scenes/0/actors/0/label: contains markup character "<"',
    ],
  },
  {
    file: "tests/bad-references.json",
    expect: [
      "duplicate actor id",
      "/scenes/0/actors/1: actor",
      "too close to actor",
      'references unknown actor "ghost"',
      'references unknown actor "phantom"',
      'references unknown actor "nobody"',
      'flow must go from one actor to a different actor',
    ],
  },
  {
    file: "tests/bad-rules.json",
    expect: [
      "must contain between 3 and 10 scenes",
      "must be at least 4 words",
      "must be at most 60 words",
      "scene is empty",
      "too many actors",
      "too many flow labels",
      "must be at most 16 characters",
      "must be ASCII English text",
    ],
  },
];

let failed = 0;
for (const c of CASES) {
  const file = path.join(ROOT, c.file);
  const r = spawnSync(process.execPath, [VALIDATOR, file], { encoding: "utf8" });
  const out = (r.stdout || "") + (r.stderr || "");
  const problems = [];
  if (r.status !== 1) problems.push(`expected exit code 1, got ${r.status}`);
  for (const needle of c.expect) {
    if (!out.includes(needle)) problems.push(`missing expected message: ${needle}`);
  }
  if (problems.length) {
    failed += 1;
    console.error(`FAIL ${c.file}`);
    for (const p of problems) console.error(`  - ${p}`);
    console.error(out.split(/\r?\n/).map((l) => `    | ${l}`).join("\n"));
  } else {
    console.log(`PASS ${c.file}: exit 1 with all ${c.expect.length} expected messages`);
  }
}

// Positive check: the shipped examples must pass.
for (const good of ["examples/dns.json", "examples/https.json"]) {
  const r = spawnSync(process.execPath, [VALIDATOR, path.join(ROOT, good)], { encoding: "utf8" });
  if (r.status !== 0) {
    failed += 1;
    console.error(`FAIL ${good}: expected exit 0, got ${r.status}`);
    console.error((r.stdout || "") + (r.stderr || ""));
  } else {
    console.log(`PASS ${good}: valid`);
  }
}

if (failed) {
  console.error(`\nValidator tests FAILED (${failed} case${failed === 1 ? "" : "s"}).`);
  process.exit(1);
}
console.log("\nAll validator tests passed.");
