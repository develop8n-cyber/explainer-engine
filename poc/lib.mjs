// Shared helpers for the explainer-engine POC scripts (poc/ is not part of the engine).
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, "..");
export const OUT = path.join(ROOT, "out");
export const PYTHON = process.env.PYTHON || "python3";
export const NODE = process.execPath;

export function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

export function log(...args) {
  console.log(new Date().toISOString().slice(11, 19), ...args);
}

export function writeJson(file, data) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function exists(file) {
  try {
    return fs.statSync(file).size > 0;
  } catch {
    return false;
  }
}

/**
 * Run a command, capture stdout/stderr, optionally append everything (plus the command line)
 * to a log file. Never throws on non-zero exit.
 */
export function run(cmd, args, { cwd = ROOT, env = process.env, timeoutMs = 0, logFile = null } = {}) {
  const res = spawnSync(cmd, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: timeoutMs || undefined,
    maxBuffer: 256 * 1024 * 1024,
  });
  const stdout = res.stdout || "";
  const stderr = res.stderr || "";
  const errText = res.error ? `${res.error.code || ""} ${res.error.message || res.error}`.trim() : "";
  if (logFile) {
    ensureDir(path.dirname(logFile));
    const shown = args.map((a) => (/[\s"']/.test(a) && a.length < 400 ? JSON.stringify(a) : a));
    const chunk =
      `\n===== $ ${cmd} ${shown.join(" ")}\n----- stdout -----\n${stdout}\n----- stderr -----\n${stderr}\n` +
      `----- exit: ${res.status}${res.signal ? ` signal=${res.signal}` : ""}${errText ? ` error=${errText}` : ""}\n`;
    fs.appendFileSync(logFile, chunk, "utf8");
  }
  return { status: res.status, signal: res.signal || null, stdout, stderr, error: res.error || null, errText };
}

export function tail(text, lines = 25, maxChars = 4000) {
  const t = String(text || "").trimEnd().split(/\r?\n/).slice(-lines).join("\n");
  return t.length > maxChars ? t.slice(-maxChars) : t;
}

export function readTail(file, lines = 25, maxChars = 4000) {
  try {
    return tail(fs.readFileSync(file, "utf8"), lines, maxChars);
  } catch {
    return "";
  }
}

export function parseJsonLoose(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function lastJsonLine(text) {
  const lines = String(text || "").trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    const s = line.trim();
    if (s.startsWith("{") && s.endsWith("}")) {
      try {
        return JSON.parse(s);
      } catch {
        // keep looking
      }
    }
  }
  return null;
}
