import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR } from "./config.ts";
import type { QqAttachment } from "./security.ts";
import { logEvent } from "./logger.ts";
import { ffmpegBin, ffprobeBin, pdftotextBin, pdftoppmBin, pythonBin, tesseractBin, tessdataDir, whisperBin } from "./dependencies.ts";

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENT_TEXT = 50_000;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGES_PER_MESSAGE = 4;
const TEXT_EXT = new Set(["txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "xml", "yaml", "yml", "log", "ini", "py", "js", "ts", "html", "htm"]);
const OFFICE_EXT = new Set(["docx", "xlsx", "pptx"]);
const AUDIO_EXT = new Set(["mp3", "wav", "ogg", "silk", "flac", "m4a", "aac", "amr"]);
const VIDEO_EXT = new Set(["mp4", "mov", "m4v", "webm", "avi", "mkv"]);
const IMAGE_EXT: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp" };

export type PromptImage = { type: "image"; data: string; mimeType: string };

function imageMime(ext: string, contentType: string, data: Buffer): string | undefined {
  const declared = contentType.split(";", 1)[0].trim().toLowerCase();
  if (declared === "image/jpg") return "image/jpeg";
  if (Object.values(IMAGE_EXT).includes(declared)) return declared;
  if (IMAGE_EXT[ext]) return IMAGE_EXT[ext];
  if (data.length >= 3 && data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (data.length >= 6 && /^GIF8[79]a$/.test(data.subarray(0, 6).toString("ascii"))) return "image/gif";
  if (data.length >= 12 && data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return undefined;
}

function extension(filename: string, contentType: string) {
  const fromName = filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || "";
  if (fromName) return fromName;
  if (contentType.includes("pdf")) return "pdf";
  if (contentType.includes("word")) return "docx";
  if (contentType.includes("sheet") || contentType.includes("excel")) return "xlsx";
  if (contentType.includes("presentation") || contentType.includes("powerpoint")) return "pptx";
  if (contentType.startsWith("text/")) return "txt";
  return "";
}

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 20_000, maxBuffer: 2 * 1024 * 1024, encoding: "utf8" }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

function runLong(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 150_000, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

function cleanOcrText(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u200b-\u200f\ufeff]/g, "")
    .replace(/[`*_~]+/g, "")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line && !/^[\s|_\-+=!@#$%^&*()\[\]{};:'",.<>/?·•]+$/.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function ocrImage(file: string): Promise<string> {
  const tessdata = tessdataDir();
  let tsv = "";
  try { tsv = await runLong(tesseractBin(), [file, "stdout", "--tessdata-dir", tessdata, "-l", "chi_sim+eng", "--psm", "6", "tsv"]); } catch {}
  const lines = new Map<string, { top: number; left: number; words: Array<{ left: number; text: string }> }>();
  for (const row of tsv.split("\n").slice(1)) {
    const cells = row.split("\t");
    if (cells.length < 12 || cells[0] !== "5" || !cells[11].trim()) continue;
    const key = `${cells[2]}:${cells[3]}:${cells[4]}`;
    const line = lines.get(key) || { top: Number(cells[7] || 0), left: Number(cells[6] || 0), words: [] };
    line.words.push({ left: Number(cells[6] || 0), text: cells[11].trim() });
    lines.set(key, line);
  }
  const ordered = [...lines.values()].sort((a, b) => a.top - b.top || a.left - b.left);
  const minLeft = Math.min(...ordered.map((line) => line.left), 0);
  const parsed = cleanOcrText(ordered.map((line) => `${line.left > minLeft + 40 ? "  " : ""}${line.words.sort((a, b) => a.left - b.left).map((word) => word.text).join(" ")}`).join("\n"));
  if (parsed) return parsed;
  const plain = await runLong(tesseractBin(), [file, "stdout", "--tessdata-dir", tessdata, "-l", "chi_sim+eng", "--psm", "6"]);
  return cleanOcrText(plain);
}

async function ocrPdf(file: string, dir: string): Promise<string> {
  await runLong(pdftoppmBin(), ["-f", "1", "-l", "5", "-r", "150", "-png", file, join(dir, "page")]);
  const pages: string[] = [];
  for (let index = 1; index <= 5; index++) {
    for (const name of [`page-${index}.png`, `page-${String(index).padStart(2, "0")}.png`, `page-${String(index).padStart(3, "0")}.png`]) {
      const path = join(dir, name); if (existsSync(path)) { pages.push(path); break; }
    }
  }
  const output: string[] = [];
  for (const page of pages) { const text = await ocrImage(page); if (text) output.push(text); }
  return output.join("\n\n");
}

async function pdfPageImages(file: string, dir: string, maxPages = 4): Promise<PromptImage[]> {
  await runLong(pdftoppmBin(), ["-f", "1", "-l", String(maxPages), "-r", "110", "-png", file, join(dir, "vision")]);
  const names = readdirSync(dir)
    .filter((name) => /^vision-\d+\.png$/.test(name))
    .sort((a, b) => Number(a.match(/\d+/)?.[0] || 0) - Number(b.match(/\d+/)?.[0] || 0))
    .slice(0, maxPages);
  return names.map((name) => ({ type: "image" as const, data: readFileSync(join(dir, name)).toString("base64"), mimeType: "image/png" }));
}

function mediaKind(ext: string, contentType: string): "audio" | "video" | undefined {
  if (AUDIO_EXT.has(ext) || /^audio\//.test(contentType) || /voice|speech|silk/.test(contentType)) return "audio";
  if (VIDEO_EXT.has(ext) || /^video\//.test(contentType)) return "video";
  return undefined;
}

async function transcribeMedia(data: Buffer, ext: string, kind: "audio" | "video"): Promise<{ text: string; images: PromptImage[] }> {
  const dir = mkdtempSync(join(CONFIG_DIR, "files", "media-"));
  const input = join(dir, `input.${ext || (kind === "video" ? "mp4" : "audio")}`);
  const audio = join(dir, "audio.wav");
  const images: PromptImage[] = [];
  try {
    const silk = data.subarray(0, 9).toString("ascii") === "#!SILK_V3" || (data[0] === 0x02 && data.subarray(1, 10).toString("ascii") === "#!SILK_V3");
    writeFileSync(input, silk && data[0] === 0x02 ? data.subarray(1) : data, { mode: 0o600 });
    if (silk) await runLong(pythonBin(), ["-c", "import pilk,sys; pilk.silk_to_wav(sys.argv[1], sys.argv[2], 24000)", input, audio]);
    else {
      try { await runLong(ffmpegBin(), ["-y", "-i", input, "-vn", "-ac", "1", "-ar", "16000", audio]); }
      catch (error) {
        if (ext !== "amr") throw error;
        await runLong(ffmpegBin(), ["-y", "-f", "amr", "-i", input, "-vn", "-ac", "1", "-ar", "16000", audio]);
      }
    }
    if (kind === "video") {
      let duration = 0;
      try { duration = Number.parseFloat((await runLong(ffprobeBin(), ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", input])).trim()); } catch {}
      if (Number.isFinite(duration) && duration > 600) throw new Error("视频超过 10 分钟，暂不支持自动理解");
      const sceneFrames: string[] = [];
      try {
        await runLong(ffmpegBin(), ["-y", "-i", input, "-vf", "select='gt(scene,0.25)',scale=1280:-1", "-frames:v", "4", "-q:v", "2", join(dir, "scene-%02d.jpg")]);
        sceneFrames.push(...readdirSync(dir).filter((name) => /^scene-\d+\.jpg$/.test(name)).sort().slice(0, 4).map((name) => join(dir, name)));
      } catch {}
      const frameCount = sceneFrames.length ? 0 : Math.max(1, Math.min(4, Number.isFinite(duration) ? Math.ceil(duration / 5) : 1));
      const frames = sceneFrames.length ? sceneFrames : Array.from({ length: frameCount }, (_, index) => {
        const seconds = duration > 0 ? duration * (index + 1) / (frameCount + 1) : 1;
        return join(dir, `frame-${index}.jpg`);
      });
      for (const frame of frames) {
        try {
          if (!existsSync(frame)) await runLong(ffmpegBin(), ["-y", "-ss", (duration > 0 ? duration * (frames.indexOf(frame) + 1) / (frames.length + 1) : 1).toFixed(2), "-i", input, "-frames:v", "1", "-q:v", "2", frame]);
          const image = readFileSync(frame);
          images.push({ type: "image", data: image.toString("base64"), mimeType: "image/jpeg" });
        } catch {}
      }
    }
    await runLong(whisperBin(), ["--model", "small", "--language", "zh", "--task", "transcribe", "--output_format", "txt", "--output_dir", dir, "--verbose", "False", audio]);
    const text = readFileSync(join(dir, "audio.txt"), "utf8").trim();
    return { text: text || "未识别到语音内容。", images };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const OFFICE_SCRIPT = String.raw`
import sys, zipfile, xml.etree.ElementTree as ET
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
path, kind = sys.argv[1], sys.argv[2]
z = zipfile.ZipFile(path)
def text_of(name):
    root = ET.fromstring(z.read(name))
    return "\n".join("".join(t.text or "" for t in node.iter() if t.tag.endswith('}t') or t.tag == 't') for node in root)
if kind == 'docx':
    print(text_of('word/document.xml'))
elif kind == 'pptx':
    names = sorted((n for n in z.namelist() if n.startswith('ppt/slides/slide') and n.endswith('.xml')), key=lambda n: int(''.join(c for c in n.rsplit('/',1)[-1] if c.isdigit()) or 0))
    for name in names:
        print('\n--- ' + name + ' ---')
        print(text_of(name))
else:
    shared = []
    if 'xl/sharedStrings.xml' in z.namelist():
        root = ET.fromstring(z.read('xl/sharedStrings.xml'))
        shared = [''.join(t.text or '' for t in si.iter() if t.tag.endswith('}t')) for si in root]
    names = sorted(n for n in z.namelist() if n.startswith('xl/worksheets/sheet') and n.endswith('.xml'))
    for name in names:
        print('\n--- ' + name + ' ---')
        root = ET.fromstring(z.read(name))
        for row in root.iter():
            if not row.tag.endswith('}row'): continue
            values = []
            for cell in row:
                if not cell.tag.endswith('}c'): continue
                v = next((x for x in cell if x.tag.endswith('}v')), None)
                value = v.text or '' if v is not None else ''
                if cell.get('t') == 's' and value:
                    try: value = shared[int(value)]
                    except Exception: pass
                elif cell.get('t') == 'inlineStr':
                    value = ''.join(t.text or '' for t in cell.iter() if t.tag.endswith('}t'))
                values.append(value)
            if any(values): print('\t'.join(values))
`;

export async function extractAttachmentText(attachment: QqAttachment, download: (url: string) => Promise<{ data: Buffer; contentType: string }>): Promise<{ text: string; parser: string; truncated: boolean }> {
  attachmentDirectory();
  const { data, contentType } = await download(attachment.url);
  return extractAttachmentTextFromData(attachment, data, contentType);
}

async function extractAttachmentTextFromData(attachment: QqAttachment, data: Buffer, contentType: string): Promise<{ text: string; parser: string; truncated: boolean }> {
  const ext = extension(attachment.filename, attachment.contentType);
  const effectiveType = contentType || attachment.contentType;
  const zipSignature = data.length >= 4 && data.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  const pdfSignature = data.subarray(0, 5).toString("ascii") === "%PDF-";
  const knownBinary = OFFICE_EXT.has(ext) || ext === "pdf" || zipSignature || pdfSignature;
  let text = "";
  let parser = "";
  if (!knownBinary && (TEXT_EXT.has(ext) || effectiveType.startsWith("text/") || /json|xml|yaml|csv/.test(effectiveType))) {
    text = data.toString("utf8"); parser = "text";
  } else {
    const dir = mkdtempSync(join(CONFIG_DIR, "files", "tmp-"));
    const file = join(dir, `input.${ext || "bin"}`);
    try {
      writeFileSync(file, data, { mode: 0o600 });
      if (pdfSignature || ext === "pdf" || effectiveType.includes("pdf")) {
        text = await run(pdftotextBin(), ["-enc", "UTF-8", file, "-"]);
        if (!text.trim()) text = await ocrPdf(file, dir);
        parser = text ? "pdf" : "unsupported";
      }
      else if (OFFICE_EXT.has(ext)) { text = await run(pythonBin(), ["-c", OFFICE_SCRIPT, file, ext]); parser = ext; }
      else if (process.platform === "darwin" && (ext === "doc" || ext === "rtf" || effectiveType.includes("word") || effectiveType.includes("rtf"))) { text = await run("textutil", ["-convert", "txt", "-stdout", file]); parser = ext || "word"; }
      else return { text: "", parser: "unsupported", truncated: false };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  text = text.replace(/\u0000/g, "").trim();
  const truncated = text.length > MAX_ATTACHMENT_TEXT;
  return { text: text.slice(0, MAX_ATTACHMENT_TEXT), parser, truncated };
}

export async function prepareAttachments(attachments: QqAttachment[], download: (url: string) => Promise<{ data: Buffer; contentType: string }>): Promise<{ text: string; images: PromptImage[] }> {
  const sections: string[] = [];
  const images: PromptImage[] = [];
  for (const [index, attachment] of attachments.entries()) {
    const name = attachment.filename.replace(/[\r\n]/g, " ").slice(0, 120);
    const size = attachment.size ? `，${attachment.size} bytes` : "";
    if (attachment.asrReferText?.trim()) {
      sections.push(`[附件 ${index + 1}: ${name}${size}；语音 ASR 参考结果]\n<attachment_text>\n${attachment.asrReferText.trim()}\n</attachment_text>`);
      continue;
    }
    let signature = "";
    try {
      attachmentDirectory();
      const { data, contentType } = await download(attachment.voiceWavUrl || attachment.url);
      signature = data.subarray(0, 32).toString("hex");
      const ext = extension(attachment.filename, attachment.contentType);
      const mimeType = imageMime(ext, contentType || attachment.contentType, data);
      if (mimeType) {
        if (data.length > MAX_IMAGE_BYTES) throw new Error(`图片超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB 限制`);
        if (images.length >= MAX_IMAGES_PER_MESSAGE) throw new Error(`单条消息最多支持 ${MAX_IMAGES_PER_MESSAGE} 张图片`);
        images.push({ type: "image", data: data.toString("base64"), mimeType });
        let ocr = "";
        const dir = mkdtempSync(join(CONFIG_DIR, "files", "ocr-"));
        try {
          const file = join(dir, `image.${ext || mimeType.split("/")[1] || "png"}`);
          writeFileSync(file, data, { mode: 0o600 });
          ocr = (await ocrImage(file)).slice(0, MAX_ATTACHMENT_TEXT);
        } catch {} finally { rmSync(dir, { recursive: true, force: true }); }
        sections.push(`[附件 ${index + 1}: ${name}${size}；图片=${mimeType}]\n图片已作为视觉输入发送，请结合用户文字识别和分析。${ocr ? `\n<attachment_text>\n${ocr}\n</attachment_text>` : ""}`);
        continue;
      }
      const kind = mediaKind(ext, contentType || attachment.contentType);
      if (kind) {
        const result = await transcribeMedia(data, ext, kind);
        if (images.length + result.images.length > MAX_IMAGES_PER_MESSAGE) throw new Error(`单条消息最多支持 ${MAX_IMAGES_PER_MESSAGE} 张图片`);
        images.push(...result.images);
        sections.push(`[附件 ${index + 1}: ${name}${size}；${kind === "video" ? "视频" : "语音"}转写]\n<attachment_text>\n${result.text}\n</attachment_text>${result.images.length ? `\n已附带 ${result.images.length} 帧视频画面。` : ""}`);
        continue;
      }
      const isPdf = ext === "pdf" || data.subarray(0, 5).toString("ascii") === "%PDF-" || (contentType || attachment.contentType).includes("pdf");
      if (isPdf) {
        const dir = mkdtempSync(join(CONFIG_DIR, "files", "pdf-"));
        const file = join(dir, "input.pdf");
        try {
          writeFileSync(file, data, { mode: 0o600 });
          let text = "";
          try { text = await run(pdftotextBin(), ["-enc", "UTF-8", file, "-"]); } catch {}
          text = text.replace(/\u0000/g, "").trim();
          if (!text) {
            const pageImages = await pdfPageImages(file, dir).catch(() => []);
            const available = Math.max(0, MAX_IMAGES_PER_MESSAGE - images.length);
            const selected = pageImages.slice(0, available);
            if (selected.length) {
              images.push(...selected);
              sections.push(`[附件 ${index + 1}: ${name}${size}；PDF 页面视觉输入]\n已附带 ${selected.length} 页扫描件画面，请直接识别图片中的文字和表格。`);
              continue;
            }
            try { text = (await ocrPdf(file, dir)).replace(/\u0000/g, "").trim(); } catch {}
          }
          if (!text) { sections.push(`[附件 ${index + 1}: ${name}${size}]\n未提取到文本内容。`); continue; }
          const truncated = text.length > MAX_ATTACHMENT_TEXT;
          sections.push(`[附件 ${index + 1}: ${name}${size}；解析器=pdf${truncated ? "；已截断" : ""}]\n<attachment_text>\n${text.slice(0, MAX_ATTACHMENT_TEXT)}\n</attachment_text>`);
        } finally { rmSync(dir, { recursive: true, force: true }); }
        continue;
      }
      const result = await extractAttachmentTextFromData(attachment, data, contentType);
      if (!result.text) { sections.push(`[附件 ${index + 1}: ${name}${size}]\n未提取到文本内容。`); continue; }
      sections.push(`[附件 ${index + 1}: ${name}${size}；解析器=${result.parser}${result.truncated ? "；已截断" : ""}]\n<attachment_text>\n${result.text}\n</attachment_text>`);
    } catch (error) {
      logEvent("attachment.failed", { name, contentType: attachment.contentType, size: attachment.size, signature, error: error instanceof Error ? error.message : String(error) });
      sections.push(`[附件 ${index + 1}: ${name}${size}]\n附件读取失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { text: sections.join("\n\n"), images };
}

export async function describeAttachments(attachments: QqAttachment[], download: (url: string) => Promise<{ data: Buffer; contentType: string }>): Promise<string> {
  return (await prepareAttachments(attachments, download)).text;
}

export function attachmentDirectory() { mkdirSync(join(CONFIG_DIR, "files"), { recursive: true, mode: 0o700 }); }
