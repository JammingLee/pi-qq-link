import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { CONFIG_DIR } from "./config.ts";

function usable(file: string): boolean {
  try {
    if (process.platform === "win32") return statSync(file).isFile();
    accessSync(file, constants.X_OK);
    return true;
  } catch { return false; }
}

function executableNames(name: string): string[] {
  if (process.platform !== "win32" || /\.[a-z0-9]+$/i.test(name)) return [name];
  const extensions = String(process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  return [name, ...extensions.map((extension) => `${name}${extension.toLowerCase()}`)];
}

export function resolveExecutable(name: string, envName?: string, candidates: string[] = []): string {
  if (envName && process.env[envName]) return process.env[envName]!;
  for (const candidate of candidates) for (const variant of executableNames(candidate)) if (usable(variant)) return variant;
  for (const directory of String(process.env.PATH || "").split(delimiter).filter(Boolean)) {
    for (const variant of executableNames(name)) {
      const candidate = join(directory, variant);
      if (usable(candidate)) return candidate;
    }
  }
  return name;
}

function venvBin(): string {
  return join(CONFIG_DIR, "venv", process.platform === "win32" ? "Scripts" : "bin");
}

export function pythonBin(): string {
  const venv = join(venvBin(), process.platform === "win32" ? "python.exe" : "python");
  return resolveExecutable(process.platform === "win32" ? "python" : "python3", "PI_QQ_PYTHON", existsSync(venv) ? [venv] : []);
}

export function ffmpegBin(): string {
  return resolveExecutable("ffmpeg", "PI_QQ_FFMPEG", process.platform === "darwin" ? ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"] : []);
}

export function ffprobeBin(): string {
  return resolveExecutable("ffprobe", "PI_QQ_FFPROBE", process.platform === "darwin" ? ["/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe"] : []);
}

export function tesseractBin(): string {
  return resolveExecutable("tesseract", "PI_QQ_TESSERACT", process.platform === "darwin" ? ["/opt/homebrew/bin/tesseract", "/usr/local/bin/tesseract"] : []);
}

export function pdftotextBin(): string {
  return resolveExecutable("pdftotext", "PI_QQ_PDFTOTEXT", process.platform === "darwin" ? ["/opt/homebrew/bin/pdftotext", "/usr/local/bin/pdftotext"] : []);
}

export function pdftoppmBin(): string {
  return resolveExecutable("pdftoppm", "PI_QQ_PDFTOPPM", process.platform === "darwin" ? ["/opt/homebrew/bin/pdftoppm", "/usr/local/bin/pdftoppm"] : []);
}

export function whisperBin(): string {
  const venv = join(venvBin(), process.platform === "win32" ? "whisper.exe" : "whisper");
  return resolveExecutable("whisper", "PI_QQ_WHISPER", existsSync(venv) ? [venv] : process.platform === "darwin" ? ["/opt/homebrew/bin/whisper", "/usr/local/bin/whisper"] : []);
}

export function piBin(): string {
  return resolveExecutable("pi", "PI_BIN");
}

export function brewBin(): string {
  return resolveExecutable("brew", "PI_QQ_BREW", ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"]);
}

function hasTesseractLanguages(dir: string): boolean {
  return existsSync(join(dir, "chi_sim.traineddata")) && existsSync(join(dir, "eng.traineddata"));
}

export function tessdataDir(): string {
  if (process.env.PI_QQ_TESSDATA) return process.env.PI_QQ_TESSDATA;
  const project = join(CONFIG_DIR, "tessdata");
  const candidates = [
    project,
    join(homedir(), ".local", "share", "tessdata"),
    "/usr/share/tesseract-ocr/5/tessdata",
    "/usr/share/tesseract-ocr/4/tessdata",
    "/usr/share/tessdata",
    "/usr/local/share/tessdata",
    "/opt/homebrew/share/tessdata",
  ];
  return candidates.find(hasTesseractLanguages) || project;
}

export function runtimePath(): string {
  const parts = [
    venvBin(),
    join(CONFIG_DIR, "bin"),
    dirname(process.execPath),
    ...(process.platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin"] : []),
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
    pdftotext: pdftotextBin(),
    pdftoppm: pdftoppmBin(),
    whisper: whisperBin(),
    tessdata: tessdataDir(),
  };
}
