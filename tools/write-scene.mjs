#!/usr/bin/env node
/**
 * tools/write-scene.mjs — AI writer: topic -> validated scene JSON.
 *
 * Env:
 *   TOPIC         required. The subject of the explainer film.
 *   BEATS         number of scenes to ask for (default 6; 3..10).
 *   VOICE         edge-tts voice (default en-US-ChristopherNeural).
 *   LLM_API_KEY   API key for the OpenAI-compatible provider (never printed).
 *   LLM_MODEL     model name.
 *   LLM_BASE_URL  base URL (e.g. https://api.openai.com/v1); /chat/completions is appended.
 *
 * Uses plain fetch (no new dependencies). The system prompt includes docs/schema.md,
 * the 15 actor types with a one-line meaning each, both shipped example JSON files,
 * and the writing rules. The reply must be ONLY a JSON object (code fences tolerated).
 * Every reply is run through tools/validate-scene.mjs (validateScene); on errors the
 * exact error list is sent back to the model, up to 4 LLM attempts total. HTTP 429/5xx
 * responses are retried with exponential backoff.
 *
 * Usage: node tools/write-scene.mjs [--out <scene.json>]
 * Default output: out/generated/scene.json (also writes <out>.report.json).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ACTOR_TYPES, FLOW_PAYLOADS, VOICES, validateScene } from "./validate-scene.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAX_ATTEMPTS = 4; // total LLM calls: initial answer + retries after validation errors
const HTTP_RETRIES = 4; // per call, for 429 / 5xx / network errors
const DEFAULT_RETRY_BASE_MS = Number(process.env.LLM_RETRY_BASE_MS || 600);
const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS || 75000); // per HTTP request, so a stalled provider cannot hang the job

const ACTOR_MEANINGS = {
  client: "a user's computer or browser",
  server: "a server that stores or serves something",
  load_balancer: "a splitter that spreads traffic across servers",
  router: "a network device that forwards packets between networks",
  cache: "a small fast store of recently used answers",
  database: "a store of organized records",
  record: "a document, answer, file or data item",
  person: "a human user or role (not a machine)",
  phone: "a smartphone or mobile device",
  cloud: "the internet or a remote computing service",
  lock: "encryption, a padlock or protected data",
  key: "a cryptographic key, password or secret credential",
  shield: "a certificate, firewall or security guard that verifies trust",
  packet: "a small unit of data travelling on a network",
  magnifier: "inspection, lookup, search or verification",
};

function fail(msg) {
  console.error(`WRITE-SCENE ERROR: ${msg}`);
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
    const payload = { model: cfg.model, messages, temperature: 0.4 };
    // OpenRouter reasoning models (e.g. Nemotron) can spend minutes thinking and return no content;
    // disable reasoning there. Other OpenAI-compatible endpoints do not get the extra field.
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

function buildSystemPrompt({ beats, voice, schemaMd, dnsExample, httpsExample }) {
  const actorLines = ACTOR_TYPES.map((t) => `- ${t}: ${ACTOR_MEANINGS[t]}`).join("\n");
  return `You are a careful explainer script writer. You turn a topic into ONE scene JSON object for a 9:16 voice-first 2D animated explainer.

OUTPUT FORMAT
- Return ONLY one JSON object: no markdown fences, no commentary, no text before or after it.
- The object must pass the schema and validator below. Any extra or unknown key is an error.

WRITING RULES
- Write exactly ${beats} scenes, in a clear order. Use the voice "${voice}".
- Narration is plain English, one clear idea per scene, 12-30 words per scene, accurate, and never packs two ideas into one scene.
- Scene 1 must be a hook: open with a concrete question, surprise or familiar situation that makes the viewer want the answer.
- Pick actor types that match the meaning of each actor; never put a type on the wrong thing (for example, never a "client" labelled "Database"). Use the one-line meanings below.
- At most 4 actors per scene, spread out on the grid (x, y between 0.05 and 0.95, every pair at least 0.35 apart). Keep layouts simple: rows, columns or triangles.
- Every scene shows something moving: give every scene at least one flow. Use "both": true for a two-way exchange instead of two opposite flows.
- Flow payload: "plain" is a white moving dot; "encrypted" is a gold moving dot with a small padlock. Use payload "encrypted" only if the topic involves security or privacy, and if it does, use it in at least one scene (on the flows where data is protected or scrambled).
- Keep it accurate: if you are not sure of a detail, state the well-established version simply.
- Text limits (count the characters carefully): film title 1-80 chars; scene title 1-20 chars (2-4 short words, hard cap 28); actor label 1-14 chars (1-3 short words, hard cap 20); flow label 1-10 chars (1-3 short words such as "Send data" or "GPS signal", hard cap 16); at most 3 labelled flows per scene; at most 8 flows per scene. If a phrase is long, choose a shorter phrase rather than testing the cap.
- ids are lowercase letters, digits and underscores, starting with a letter, max 24 chars, unique within a scene. highlight and camera.focus may only name actors in that scene. A flow's from and to must be different actors.
- All times are fractions of the scene (0..1), never seconds: "at" is when the flow starts, and it travels for the next 16% of the scene. Use "at" values between 0.05 and 0.85.
- Every string is plain printable ASCII with no markup characters: no < > { } \`. Narration may only use letters, digits, spaces and . , ; : ! ? ' " - ( ).
- Voice must be exactly "${voice}". If the topic is not in English, still write the film in plain English.

ACTOR TYPES (enum) AND MEANING
${actorLines}

ALLOWED FLOW PAYLOADS: ${FLOW_PAYLOADS.join(", ")} (omit the key or use "plain" for a normal flow).

FULL SCHEMA DOCUMENTATION (docs/schema.md)
${schemaMd}

FULL EXAMPLE JSON 1 (examples/dns.json)
${dnsExample}

FULL EXAMPLE JSON 2 (examples/https.json)
${httpsExample}
`;
}

async function main() {
  process.chdir(ROOT);
  const args = process.argv.slice(2);
  const outIdx = args.indexOf("--out");
  const outArg = outIdx >= 0 ? args[outIdx + 1] : "out/generated/scene.json";
  if (!outArg) fail("--out needs a file path.");
  const outAbs = path.resolve(ROOT, outArg);
  const outRel = path.relative(ROOT, outAbs).split(path.sep).join("/");

  const topic = (process.env.TOPIC || "").trim();
  if (!topic) fail('TOPIC is empty. Set TOPIC (the workflow input "topic"), for example TOPIC="How GPS works".');

  const beatsRaw = (process.env.BEATS || "6").trim();
  if (!/^\d+$/.test(beatsRaw)) fail(`BEATS must be a whole number between 3 and 10 (got "${beatsRaw}").`);
  const beats = Number(beatsRaw);
  if (beats < 3 || beats > 10) fail(`BEATS must be between 3 and 10 (got ${beats}).`);

  const voice = (process.env.VOICE || "").trim() || "en-US-ChristopherNeural";
  if (!VOICES.includes(voice)) fail(`unsupported VOICE "${voice}". Allowed voices: ${VOICES.join(", ")}.`);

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

  let schemaMd, dnsExample, httpsExample;
  try {
    schemaMd = fs.readFileSync(path.join(ROOT, "docs/schema.md"), "utf8");
    dnsExample = fs.readFileSync(path.join(ROOT, "examples/dns.json"), "utf8");
    httpsExample = fs.readFileSync(path.join(ROOT, "examples/https.json"), "utf8");
  } catch (e) {
    fail(`could not read prompt reference files (docs/schema.md, examples/dns.json, examples/https.json): ${e.message}`);
  }

  const systemPrompt = buildSystemPrompt({ beats, voice, schemaMd, dnsExample, httpsExample });
  const userPrompt = `Topic: ${topic}\n\nWrite the ${beats}-scene explainer scene JSON for this topic now. Return ONLY the JSON object.`;
  let messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt },
  ];

  console.log(`write-scene: topic="${topic}" beats=${beats} voice=${voice} model=${model} url=${url} maxAttempts=${MAX_ATTEMPTS}`);
  const attempts = [];
  let accepted = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    console.log(`write-scene: LLM attempt ${attempt}/${MAX_ATTEMPTS}`);
    let raw;
    try {
      raw = await callModel(messages, cfg);
    } catch (e) {
      fs.mkdirSync(path.dirname(outAbs), { recursive: true });
      fs.writeFileSync(`${outAbs}.report.json`, JSON.stringify({
        ok: false, topic, beats, voice, model, baseUrl, url, maxAttempts: MAX_ATTEMPTS,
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
      errors = validateScene(parsed.value);
    }

    if (!errors.length) {
      attempts.push({ attempt, outcome: "accepted" });
      accepted = parsed.value;
      break;
    }

    const errText = formatErrorList(errors);
    attempts.push({ attempt, outcome: "rejected", errorCount: errors.length, errors: errors.map((e) => `${e.pointer}: ${e.message}`) });
    console.error(`write-scene: attempt ${attempt} rejected by validator (${errors.length} error${errors.length === 1 ? "" : "s"}):\n${errText}`);
    if (attempt === MAX_ATTEMPTS) break;
    messages = [
      ...messages,
      { role: "assistant", content: raw },
      { role: "user", content: `Your scene JSON failed validation with ${errors.length} error${errors.length === 1 ? "" : "s"}:\n${errText}\n\nFix every error and return ONLY the corrected JSON object. For every error that says a string is too long, replace it with a much shorter text (well under the limit), and keep everything that was already valid unchanged.` },
    ];
  }

  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  if (!accepted) {
    const last = attempts[attempts.length - 1];
    const report = {
      ok: false, topic, beats, voice, model, baseUrl, url, maxAttempts: MAX_ATTEMPTS,
      attempts, finishedAt: new Date().toISOString(),
    };
    fs.writeFileSync(`${outAbs}.report.json`, JSON.stringify(report, null, 2) + "\n", "utf8");
    const lastList = last && last.errors && last.errors.length ? "\n" + last.errors.map((x) => `- ${x}`).join("\n") : "";
    fail(`all ${MAX_ATTEMPTS} attempts failed; no valid scene was produced. Last attempt: ${last ? last.outcome : "unknown"}${lastList}`);
  }

  fs.writeFileSync(outAbs, JSON.stringify(accepted, null, 2) + "\n", "utf8");
  const report = {
    ok: true, topic, beats, voice, model, baseUrl, url, maxAttempts: MAX_ATTEMPTS,
    acceptedAttempt: attempts.length, attempts, output: outRel,
    title: accepted.title, scenes: accepted.scenes.length,
    finishedAt: new Date().toISOString(),
  };
  fs.writeFileSync(`${outAbs}.report.json`, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(`write-scene: OK on attempt ${attempts.length}/${MAX_ATTEMPTS}: ${outRel} ("${accepted.title}", ${accepted.scenes.length} scenes)`);
  for (const a of attempts) {
    if (a.outcome === "rejected") console.log(`  attempt ${a.attempt}: rejected with ${a.errorCount} validator error(s)`);
  }
}

main().catch((e) => fail(e && e.message ? redact(e.message) : String(e)));
