import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ignored = new Set(["node_modules", ".git", "venv", "tessdata", "models", "files", "backup", "logs"]);
const forbiddenNames = new Set(["config.json", "state.json", "runtime.json", "gateway.json", "reminders.json", "buttons.json", "tasks.json", "forms.json", "form-answers.json", "interactions.json", "uploads.json", ".env"]);
const localConfig = join(homedir(), ".pi", "agent", "qq", "config.json");
const privateValues = new Set();

try {
  const config = JSON.parse(readFileSync(localConfig, "utf8"));
  for (const key of ["appId", "appSecret"]) if (config[key]) privateValues.add(String(config[key]));
  for (const key of ["allowedUserOpenids", "allowedGroupOpenids"]) for (const value of config[key] || []) privateValues.add(String(value));
} catch {}

function walk(directory) {
  const output = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (ignored.has(entry.name) || entry.name.startsWith(".") && entry.name !== ".github") continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) output.push(...walk(path));
    else output.push(path);
  }
  return output;
}

const failures = [];
for (const file of walk(root)) {
  const name = relative(root, file);
  if (forbiddenNames.has(relative(root, file).split(/[\\/]/).pop())) failures.push(`${name}: forbidden runtime file`);
  if (file.endsWith(".tgz")) failures.push(`${name}: packed archive`);
  let text;
  try { text = readFileSync(file, "utf8"); } catch { continue; }
  if (/\/Users\/[A-Za-z0-9._-]+/.test(text)) failures.push(`${name}: personal absolute path`);
  for (const value of privateValues) if (value.length >= 6 && text.includes(value)) failures.push(`${name}: contains local private value`);
  for (const match of text.matchAll(/"appSecret"\s*:\s*"([^"]+)"/g)) {
    const value = match[1];
    if (value && !/^(YOUR_|your_|<|test$|secret$)/i.test(value)) failures.push(`${name}: non-placeholder appSecret`);
  }
}

if (failures.length) {
  console.error("Sensitive information check failed:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exitCode = 1;
} else {
  console.log("Sensitive information check passed.");
}
