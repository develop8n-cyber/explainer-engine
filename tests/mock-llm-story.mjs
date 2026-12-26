#!/usr/bin/env node
// Self-contained test for tools/write-story.mjs without a real API key.
// Starts a local OpenAI-compatible mock server on 127.0.0.1 with two routes:
//
//   /fable/...  1. HTTP 429 (rate limit)            -> writer must retry with backoff
//               2. a scripted BAD fable (validator errors) -> writer must send the exact error list back
//               3. a scripted GOOD fable in a ```json fence -> writer must accept it
//   /riddle/... 1. a scripted BAD riddle (missing pause + wrong reveal)
//               2. a scripted GOOD riddle in a ```json fence -> accepted on attempt 2
//
// and checks the retry loop, the prompt contents (schema, enums, forbid-list, both templates,
// both full examples), the error feedback, the output files, the reports, default voices and
// that the API key is never printed.
//
// Usage: node tests/mock-llm-story.mjs

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateStory } from "../tools/validate-story.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WRITER = path.join(ROOT, "tools", "write-story.mjs");
const TEST_KEY = "sk-test-secret-key-story-123-do-not-print";
const load = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));

const GOOD_FABLE = load("examples/fable-snow-key.json");
GOOD_FABLE.title = "The Mock Fable";
GOOD_FABLE.cast = GOOD_FABLE.cast.map((c) => ({ ...c }));
GOOD_FABLE.cast[0].voice = "en-US-GuyNeural";
GOOD_FABLE.scenes.forEach((s) => { s.actors = s.actors.map((a) => ({ ...a })); });

const BAD_FABLE = JSON.parse(JSON.stringify(GOOD_FABLE));
BAD_FABLE.title = "The Fight";
BAD_FABLE.scenes[0].title = "The Fight";
BAD_FABLE.scenes[0].narration = "The fox can fly over the tall tree and never asks for help.";
delete BAD_FABLE.scenes[1].look;

const GOOD_RIDDLE = load("examples/riddle-night-watcher.json");
GOOD_RIDDLE.title = "The Quiet Friend";

const BAD_RIDDLE = JSON.parse(JSON.stringify(GOOD_RIDDLE));
delete BAD_RIDDLE.scenes[2].pause;
BAD_RIDDLE.scenes[2].narration = "The meadow is green and the wind is still.";
BAD_RIDDLE.scenes[3].reveal = "SOMETHING QUIET";

const expectedFableErrors = validateStory(BAD_FABLE).map((e) => `- ${e.pointer}: ${e.message}`);
const expectedRiddleErrors = validateStory(BAD_RIDDLE).map((e) => `- ${e.pointer}: ${e.message}`);
if (!expectedFableErrors.some((l) => l.includes('contains forbidden word "fight"'))) {
  console.error("mock test setup error: bad fable did not produce the expected forbidden-word error");
  process.exit(1);
}
if (!expectedRiddleErrors.some((l) => l.includes('exactly one silent pause scene'))) {
  console.error("mock test setup error: bad riddle did not produce the expected pause error");
  process.exit(1);
}
if (validateStory(GOOD_FABLE).length || validateStory(GOOD_RIDDLE).length) {
  console.error("mock test setup error: good mock stories do not validate");
  process.exit(1);
}

const requests = [];
const counts = { fable: 0, riddle: 0 };
const chat = (content) => ({
  id: "mock", object: "chat.completion", model: "mock-model",
  choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
});

const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    let body = null;
    try { body = JSON.parse(raw); } catch { /* keep null */ }
    const url = String(req.url || "");
    const kind = url.includes("/fable/") ? "fable" : url.includes("/riddle/") ? "riddle" : null;
    requests.push({ url, method: req.method, auth: req.headers.authorization || "", body, kind });
    const send = (status, obj, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(JSON.stringify(obj));
    };
    if (req.method !== "POST" || !url.endsWith("/chat/completions") || !kind) {
      send(404, { error: "not found" });
      return;
    }
    const n = ++counts[kind];
    if (kind === "fable") {
      if (n === 1) return send(429, { error: { message: "mock rate limit", type: "rate_limit_error" } }, { "Retry-After": "0" });
      if (n === 2) return send(200, chat(JSON.stringify(BAD_FABLE)));
      if (n === 3) return send(200, chat("Here is the fable you asked for:\n```json\n" + JSON.stringify(GOOD_FABLE, null, 2) + "\n```\n"));
    } else if (kind === "riddle") {
      if (n === 1) return send(200, chat(JSON.stringify(BAD_RIDDLE)));
      if (n === 2) return send(200, chat("```json\n" + JSON.stringify(GOOD_RIDDLE, null, 2) + "\n```"));
    }
    send(500, { error: { message: `unexpected extra request ${n} for ${kind}` } });
  });
});

function runWriter(port, outFile, env, kind) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [WRITER, "--out", outFile], {
      cwd: ROOT,
      env: {
        ...process.env,
        VOICE: "",
        LLM_API_KEY: TEST_KEY,
        LLM_MODEL: "mock-model",
        LLM_BASE_URL: `http://127.0.0.1:${port}/${kind}/v1`,
        LLM_RETRY_BASE_MS: "10",
        ...env,
      },
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

const problems = [];
const expect = (cond, msg) => { if (!cond) problems.push(msg); };
const tool = (o, n) => `node tools/${n}: ${o.pointer}: ${o.message}`;

async function main() {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mock-llm-story-"));
  const fableOut = path.join(tmpDir, "fable.json");
  const riddleOut = path.join(tmpDir, "riddle.json");
  try {
    // ------------------------------------------------------------ fable run: 429 -> bad -> good
    const rf = await runWriter(port, fableOut, { TOPIC: "a fox who is too proud to ask for help", FORMAT: "fable" }, "fable");
    const outF = rf.stdout + rf.stderr;
    const fableReqs = requests.filter((r) => r.kind === "fable");
    expect(rf.code === 0, `fable writer exited ${rf.code}, expected 0\n${outF}`);
    expect(fableReqs.length === 3, `expected 3 fable HTTP requests (429, bad, good), got ${fableReqs.length}`);
    if (fableReqs.length >= 3) {
      const sys = (fableReqs[0].body && fableReqs[0].body.messages && fableReqs[0].body.messages[0] && fableReqs[0].body.messages[0].content) || "";
      const mustHave = [
        "docs/story-schema.md", "examples/riddle-night-watcher.json", "examples/fable-snow-key.json",
        "riddle", "fable", "28-70", "85-165", "4 scenes", "6 scenes",
        "person: a toy person", "fox: a toy fox", "owl: a toy owl", "bird: a small toy bird",
        "meadow-day", "forest-night", "snow-dawn",
        "wide:", "push_in:", "close:", "orbit:", "follow:",
        "tree", "bush", "rock", "sign", "field", "chest", "key", "lantern", "door", "hat",
        "walk_to", "point", "jump", "appear", "turn", "fall", "vanish", "grow",
        "kill", "fly", "open", "dance", "forbidden", "en-US-GuyNeural", "a shadow",
      ];
      for (const needle of mustHave) {
        expect(sys.toLowerCase().includes(needle.toLowerCase()), `system prompt is missing required content: ${needle}`);
      }
      const user0 = (fableReqs[0].body.messages.find((m) => m.role === "user") || {}).content || "";
      expect(user0.includes("a fox who is too proud to ask for help"), "fable user prompt is missing the topic");
      expect(user0.includes('voice "en-US-GuyNeural"'), "fable user prompt is missing the default fable voice en-US-GuyNeural");
      const third = fableReqs[2].body.messages;
      const lastUser = [...third].reverse().find((m) => m.role === "user");
      const content = lastUser ? lastUser.content : "";
      for (const line of expectedFableErrors) {
        expect(content.includes(line), `retry prompt is missing exact validator error: ${line}`);
      }
      expect(third.some((m) => m.role === "assistant" && typeof m.content === "string" && m.content.includes("The Fight")), "retry prompt did not include the model's previous bad answer as an assistant message");
    }
    for (const q of requests) expect(q.auth === `Bearer ${TEST_KEY}`, `request ${q.url} had wrong Authorization header`);
    expect(!outF.includes(TEST_KEY), "the API key appeared in the fable writer's output");
    expect(fs.existsSync(fableOut), "writer did not create the fable output file");
    if (fs.existsSync(fableOut)) {
      const written = JSON.parse(fs.readFileSync(fableOut, "utf8"));
      const verrs = validateStory(written);
      expect(verrs.length === 0, `written fable failed validation: ${verrs.map(tool).join("; ")}`);
      expect(written.title === GOOD_FABLE.title, `written fable title is "${written.title}", expected "${GOOD_FABLE.title}"`);
    }
    const repFile = `${fableOut}.report.json`;
    expect(fs.existsSync(repFile), "writer did not create the fable report file");
    if (fs.existsSync(repFile)) {
      const rep = JSON.parse(fs.readFileSync(repFile, "utf8"));
      expect(rep.ok === true, "fable report.ok is not true");
      expect(rep.acceptedAttempt === 2, `fable report.acceptedAttempt is ${rep.acceptedAttempt}, expected 2`);
      expect(rep.format === "fable" && rep.voice === "en-US-GuyNeural", "fable report format/voice fields are wrong");
      const rej = (rep.attempts || []).find((a) => a.outcome === "rejected");
      expect(rej && rej.errorCount === expectedFableErrors.length, `fable report should record the rejected attempt with ${expectedFableErrors.length} validator errors`);
      expect(!JSON.stringify(rep).includes(TEST_KEY), "the API key appeared in the fable report");
    }

    // ------------------------------------------------------------ riddle run: bad -> good
    const rr = await runWriter(port, riddleOut, { TOPIC: "a riddle whose answer is the moon", FORMAT: "riddle" }, "riddle");
    const outR = rr.stdout + rr.stderr;
    const riddleReqs = requests.filter((r) => r.kind === "riddle");
    expect(rr.code === 0, `riddle writer exited ${rr.code}, expected 0\n${outR}`);
    expect(riddleReqs.length === 2, `expected 2 riddle HTTP requests (bad, good), got ${riddleReqs.length}`);
    if (riddleReqs.length >= 2) {
      const user0 = (riddleReqs[0].body.messages.find((m) => m.role === "user") || {}).content || "";
      expect(user0.includes("a riddle whose answer is the moon"), "riddle user prompt is missing the topic");
      expect(user0.includes('voice "en-GB-RyanNeural"'), "riddle user prompt is missing the default riddle voice en-GB-RyanNeural");
      const second = riddleReqs[1].body.messages;
      const lastUser = [...second].reverse().find((m) => m.role === "user");
      const content = lastUser ? lastUser.content : "";
      for (const line of expectedRiddleErrors) {
        expect(content.includes(line), `riddle retry prompt is missing exact validator error: ${line}`);
      }
    }
    expect(!outR.includes(TEST_KEY), "the API key appeared in the riddle writer's output");
    expect(fs.existsSync(riddleOut), "writer did not create the riddle output file");
    if (fs.existsSync(riddleOut)) {
      const written = JSON.parse(fs.readFileSync(riddleOut, "utf8"));
      const verrs = validateStory(written);
      expect(verrs.length === 0, `written riddle failed validation: ${verrs.map(tool).join("; ")}`);
      expect(written.title === GOOD_RIDDLE.title, `written riddle title is "${written.title}", expected "${GOOD_RIDDLE.title}"`);
      expect(written.answer === GOOD_RIDDLE.answer, `written riddle answer is "${written.answer}", expected "${GOOD_RIDDLE.answer}"`);
    }
    const repRFile = `${riddleOut}.report.json`;
    expect(fs.existsSync(repRFile), "writer did not create the riddle report file");
    if (fs.existsSync(repRFile)) {
      const rep = JSON.parse(fs.readFileSync(repRFile, "utf8"));
      expect(rep.ok === true && rep.acceptedAttempt === 2, `riddle report ok/acceptedAttempt wrong (ok=${rep.ok}, acceptedAttempt=${rep.acceptedAttempt})`);
      expect(rep.format === "riddle" && rep.voice === "en-GB-RyanNeural", "riddle report format/voice fields are wrong");
      expect(!JSON.stringify(rep).includes(TEST_KEY), "the API key appeared in the riddle report");
    }
    expect(requests.length === 5, `expected 5 total HTTP requests, got ${requests.length}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  if (problems.length) {
    console.error("MOCK LLM STORY TEST FAILED:");
    for (const p of problems) console.error("  - " + p);
    process.exit(1);
  }
  console.log("PASS tests/mock-llm-story.mjs: fable 429 retried with backoff, bad fable rejected, exact validator errors sent back, fenced fable accepted on attempt 2; riddle bad story rejected and fixed on attempt 2; prompts carry schema + enums + forbid-list + both examples; default voices applied; API key never printed");
}

main().catch((e) => {
  console.error("MOCK LLM STORY TEST ERROR:", e && e.stack ? e.stack : e);
  process.exit(1);
});
