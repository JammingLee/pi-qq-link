import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const changelog = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
const start = changelog.indexOf(`## [${pkg.version}]`);
if (start < 0) throw new Error(`CHANGELOG missing ${pkg.version}`);
const rest = changelog.slice(start + 1);
const next = rest.indexOf("\n## [");
const notes = (next >= 0 ? rest.slice(0, next) : rest).trim();
process.stdout.write(`${notes}\n`);
