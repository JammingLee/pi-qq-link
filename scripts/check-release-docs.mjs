import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(process.cwd());
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
const readme = readFileSync(join(root, "README.md"), "utf8");
const published = process.argv.includes("--published");
const candidates = [
  join(process.env.HOME || "", "Documents", "Obsidian Vault", "Project", "My Projects", "pi-qq-link", "发布与迭代.md"),
  join(process.env.HOME || "", "Documents", "Obsidian Vault", "Project", "pi-qq-link", "发布与迭代.md"),
  join(process.env.HOME || "", "Documents", "Obsidian Vault", "项目", "我的项目", "pi-qq-link", "发布与迭代.md"),
];
const notePath = candidates.find(existsSync);
const note = notePath ? readFileSync(notePath, "utf8") : "";
const failures = [];
if (pkg.version !== lock.version) failures.push("package-lock version mismatch");
if (!changelog.includes(`## [${pkg.version}]`)) failures.push(`CHANGELOG missing ${pkg.version}`);
if (!readme.includes(pkg.version)) failures.push(`README missing ${pkg.version}`);
if (notePath && !note.includes(pkg.version)) failures.push("Obsidian release note missing current version");
if (published && (!notePath || note.includes(`${pkg.version}（本地待发布）`))) failures.push("Obsidian release note is not marked published");
if (failures.length) { console.error(failures.join("\n")); process.exit(1); }
console.log(`Release documentation check passed for ${pkg.version}.`);
