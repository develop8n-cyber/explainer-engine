#!/usr/bin/env node
// Self-contained test for tools/write-scene.mjs without a real API key.
// Starts a local OpenAI-compatible mock server on 127.0.0.1 that returns, in order:
//   1. HTTP 429 (rate limit)            -> writer must retry with backoff
//   2. a scripted BAD scene (validator errors) -> writer must send the exact error list back
//   3. a scripted GOOD scene in a ```json fence -> writer must accept it
// and checks the retry loop, the error feedback, the output file and that the key is never printed.
//
// Usage: node tests/mock-llm.mjs

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateScene } from "../tools/validate-scene.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WRITER = path.join(ROOT, "tools", "write-scene.mjs");
const TEST_KEY = "sk-test-secret-key-123-do-not-print";

const BAD_SCENE = {
  title: "Broken mock scene",
  voice: "en-US-ChristopherNeural",
  scenes: [
    {
      narration: "Too short.",
      title: "Bad scene",
      actors: [
        { id: "wall", type: "firewall", x: 0.2, y: 0.2, label: "Wall" },
        { id: "box", type: "server", x: 0.8, y: 0.2, label: "Box" },
      ],
      flows: [{ from: "box", to: "wall", at: 0.1, payload: "rot13" }],
    },
    {
      narration: "A second scene so that the scene count itself is valid here.",
      title: "Second scene",
      actors: [{ id: "a", type: "key", x: 0.5, y: 0.5, label: "Key" }],
    },
    {
      narration: "A third scene so that only the scripted errors fail here.",
      title: "Third scene",
      actors: [{ id: "b", type: "cloud", x: 0.5, y: 0.5, label: "Cloud" }],
    },
  ],
};

const GOOD_SCENE = {
  title: "How the mock test works",
  voice: "en-US-ChristopherNeural",
  scenes: [
    {
      narration: "A local mock server answers the writer twice to prove the retry loop works.",
      title: "First bad answer",
      actors: [
        { id: "writer", type: "server", x: 0.2, y: 0.25, label: "Scene writer" },
        { id: "mock", type: "cloud", x: 0.8, y: 0.25, label: "Mock model" },
      ],
      flows: [
        { from: "writer", to: "mock", at: 0.1, label: "Request", both: true },
        { from: "mock", to: "writer", at: 0.5, label: "Bad JSON", payload: "encrypted" },
      ],
      highlight: ["mock"],
      camera: { focus: "mock" },
    },
    {
      narration: "The validator rejects the bad answer and sends the exact error list back.",
      title: "Errors go back",
      actors: [
        { id: "writer", type: "server", x: 0.2, y: 0.25, label: "Scene writer" },
        { id: "check", type: "magnifier", x: 0.8, y: 0.25, label: "Validator" },
      ],
      flows: [{ from: "writer", to: "check", at: 0.1, label: "Check" }],
      highlight: ["check"],
      camera: { focus: "check" },
    },
    {
      narration: "The second answer passes validation and is written out as the final scene file.",
      title: "Good scene saved",
      actors: [
        { id: "check", type: "magnifier", x: 0.2, y: 0.25, label: "Validator" },
        { id: "file", type: "record", x: 0.8, y: 0.25, label: "Scene JSON" },
      ],
      flows: [{ from: "check", to: "file", at: 0.1, label: "Write" }],
      highlight: ["file"],
      camera: { focus: "file" },
    },
  ],
};

const expectedBadErrors = validateScene(BAD_SCENE).map((e) => `- ${e.pointer}: ${e.message}`);
if (!expectedBadErrors.some((l) => l.includes('unknown actor type "firewall"'))) {
  console.error("mock test setup error: bad scene did not produce the expected firewall error");
  process.exit(1);
}

const requests = [];
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    let body = null;
    try { body = JSON.parse(raw); } catch { /* keep null */ }
    const rec = {
      url: req.url,
      method: req.method,
      auth: req.headers.authorization || "",
      body,
    };
    requests.push(rec);
    const n = requests.length;
    const send = (status, obj, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(JSON.stringify(obj));
    };
    if (req.method !== "POST" || !String(req.url).endsWith("/chat/completions")) {
      send(404, { error: "not found" });
      return;
    }
    if (n === 1) {
      send(429, { error: { message: "mock rate limit", type: "rate_limit_error" } }, { "Retry-After": "0" });
      return;
    }
    if (n === 2) {
      send(200, {
        id: "mock-1", object: "chat.completion", model: "mock-model",
        choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(BAD_SCENE) }, finish_reason: "stop" }],
      });
      return;
    }
    if (n === 3) {
      const fenced = "Here is the scene you asked for:\n```json\n" + JSON.stringify(GOOD_SCENE, null, 2) + "\n```\n";
      send(200, {
        id: "mock-2", object: "chat.completion", model: "mock-model",
        choices: [{ index: 0, message: { role: "assistant", content: fenced }, finish_reason: "stop" }],
      });
      return;
    }
    send(500, { error: { message: `unexpected extra request ${n}` } });
  });
});

function runWriter(port, outFile) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [WRITER, "--out", outFile], {
      cwd: ROOT,
      env: {
        ...process.env,
        TOPIC: "How the mock test works",
        BEATS: "3",
        VOICE: "en-US-ChristopherNeural",
        LLM_API_KEY: TEST_KEY,
        LLM_MODEL: "mock-model",
        LLM_BASE_URL: `http://127.0.0.1:${port}/v1`,
        LLM_RETRY_BASE_MS: "10",
      },
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function main() {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mock-llm-"));
  const outFile = path.join(tmpDir, "scene.json");
  const problems = [];
  try {
    const r = await runWriter(port, outFile);
    const out = r.stdout + r.stderr;
    if (r.code !== 0) problems.push(`writer exited ${r.code}, expected 0\n${out}`);
    if (requests.length !== 3) problems.push(`expected 3 HTTP requests (429, bad, good), got ${requests.length}`);

    // 1. system prompt content checks (from the first request)
    const sys = requests[0] && requests[0].body && requests[0].body.messages && requests[0].body.messages[0] && requests[0].body.messages[0].content || "";
    const mustHave = [
      "docs/schema.md", "examples/dns.json", "examples/https.json",
      "person:", "phone:", "cloud:", "lock:", "key:", "shield:", "packet:", "magnifier:",
      "client:", "server:", "load_balancer:", "router:", "cache:", "database:", "record:",
      "12-30 words", "hook", "at most 4 actors", 'payload "encrypted"',
    ];
    for (const needle of mustHave) {
      if (!sys.toLowerCase().includes(needle.toLowerCase())) problems.push(`system prompt is missing required content: ${needle}`);
    }

    // 2. auth header on every request, never printed
    for (const q of requests) {
      if (q.auth !== `Bearer ${TEST_KEY}`) problems.push(`request ${requests.indexOf(q) + 1} had wrong Authorization header`);
    }
    if (out.includes(TEST_KEY)) problems.push("the API key appeared in the writer's output");

    // 3. the retry message carried the exact validator error list back to the model
    const third = requests[2] && requests[2].body && requests[2].body.messages;
    if (!Array.isArray(third)) {
      problems.push("third request had no messages array");
    } else {
      const lastUser = [...third].reverse().find((m) => m.role === "user");
      const content = lastUser ? lastUser.content : "";
      for (const line of expectedBadErrors) {
        if (!content.includes(line)) problems.push(`retry prompt is missing exact validator error: ${line}`);
      }
      const hasAssistantBad = third.some((m) => m.role === "assistant" && typeof m.content === "string" && m.content.includes("Broken mock scene"));
      if (!hasAssistantBad) problems.push("retry prompt did not include the model's previous bad answer as an assistant message");
    }

    // 4. output file + report
    if (!fs.existsSync(outFile)) {
      problems.push("writer did not create the output scene file");
    } else {
      const written = JSON.parse(fs.readFileSync(outFile, "utf8"));
      const verrs = validateScene(written);
      if (verrs.length) problems.push(`written scene failed validation: ${verrs.map((e) => e.pointer + ": " + e.message).join("; ")}`);
      if (written.title !== GOOD_SCENE.title) problems.push(`written title is "${written.title}", expected "${GOOD_SCENE.title}"`);
    }
    const reportFile = `${outFile}.report.json`;
    if (!fs.existsSync(reportFile)) {
      problems.push("writer did not create the report file");
    } else {
      const rep = JSON.parse(fs.readFileSync(reportFile, "utf8"));
      if (!rep.ok) problems.push("report.ok is not true");
      if (rep.acceptedAttempt !== 2) problems.push(`report.acceptedAttempt is ${rep.acceptedAttempt}, expected 2`);
      const rej = (rep.attempts || []).find((a) => a.outcome === "rejected");
      if (!rej || rej.errorCount !== expectedBadErrors.length) problems.push(`report should record the rejected attempt with ${expectedBadErrors.length} validator errors`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  if (problems.length) {
    console.error("MOCK LLM TEST FAILED:");
    for (const p of problems) console.error("  - " + p);
    process.exit(1);
  }
  console.log("PASS tests/mock-llm.mjs: HTTP 429 retried with backoff, bad scene rejected, exact validator errors sent back, good fenced scene accepted on writer attempt 2, API key never printed");
}

main().catch((e) => {
  console.error("MOCK LLM TEST ERROR:", e && e.stack ? e.stack : e);
  process.exit(1);
});
