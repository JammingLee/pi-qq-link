import { accessSync, constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { CONFIG_DIR } from "./config.ts";

function usable(file: string): boolean {
  try { accessSync(file, constants.X_OK); return true; } catch { return false; }
}

export function resolveExecutable(name: string, envName?: string, candidates: string[] = []): string {
  if (envName && process.env[envName]) return process.env[envName]!;
  for (const candidate of candidates) if (usable(candidate)) return candidate;
  for (const directory of String(process.env.PATH || "").split(delimiter).filter(Boolean)) {
    const candidate = join(directory, name);
    if (usable(candidate)) return candidate;
  }
  return name;
}

export function pythonBin(): string {
  const venv = join(CONFIG_DIR, "venv", "bin", "python");
  return resolveExecutable("python3", "PI_QQ_PYTHON", existsSync(venv) ? [venv] : []);
}

export function ffmpegBin(): string {
  return resolveExecutable("ffmpeg", "PI_QQ_FFMPEG", ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"]);
}

export function ffprobeBin(): string {
  return resolveExecutable("ffprobe", "PI_QQ_FFPROBE", ["/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe"]);
}

export function tesseractBin(): string {
  return resolveExecutable("tesseract", "PI_QQ_TESSERACT", ["/opt/homebrew/bin/tesseract", "/usr/local/bin/tesseract"]);
}

export function pdftoppmBin(): string {
  return resolveExecutable("pdftoppm", "PI_QQ_PDFTOPPM", ["/opt/homebrew/bin/pdftoppm", "/usr/local/bin/pdftoppm"]);
}

export function whisperBin(): string {
  return resolveExecutable("whisper", "PI_QQ_WHISPER", ["/opt/homebrew/bin/whisper", "/usr/local/bin/whisper"]);
}

export function piBin(): string {
  return resolveExecutable("pi", "PI_BIN");
}

export function brewBin(): string {
  return resolveExecutable("brew", "PI_QQ_BREW", ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"]);
}

export function tessdataDir(): string {
  if (process.env.PI_QQ_TESSDATA) return process.env.PI_QQ_TESSDATA;
  const project = join(CONFIG_DIR, "tessdata");
  if (existsSync(project)) return project;
  const legacy = join(homedir(), ".local", "share", "tessdata");
  if (existsSync(legacy)) return legacy;
  return project;
}

export function runtimePath(): string {
  const parts = [
    join(CONFIG_DIR, "venv", "bin"),
    join(CONFIG_DIR, "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    String(process.env.PATH || ""),
  ];
  return [...new Set(parts.filter(Boolean))].join(delimiter);
}

export function dependencyReport() {
  return {
    node: process.execPath,
    pi: piBin(),
    python: pythonBin(),
    ffmpeg: ffmpegBin(),
    ffprobe: ffprobeBin(),
    tesseract: tesseractBin(),
    pdftoppm: pdftoppmBin(),
    whisper: whisperBin(),
    tessdata: tessdataDir(),
  };
}
