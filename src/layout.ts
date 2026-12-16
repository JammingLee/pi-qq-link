import { chunkMarkdownReply, chunkReply } from "./conversation.ts";

export type LayoutMode = "auto" | "mobile" | "desktop" | "text" | "markdown";

export type LayoutDecision = {
  mode: LayoutMode;
  markdown: boolean;
  reason: string;
};

const MARKDOWN_HINT = /(^|\n)#{1,6}\s+|\*\*[^*]+\*\*|__[^_]+__|(^|\n)\s*[-*+]\s+|\[[^\]]+\]\(https?:\/\//;

export function chooseLayout(content: string, mode: LayoutMode = "auto"): LayoutDecision {
  const text = content.trim();
  if (mode === "text") return { mode, markdown: false, reason: "forced-text" };
  if (mode === "markdown") return { mode, markdown: true, reason: "forced-markdown" };
  if (mode === "mobile") return { mode, markdown: true, reason: "mobile-friendly-markdown" };
  if (mode === "desktop") return { mode, markdown: true, reason: "desktop-rich-markdown" };

  if (!text) return { mode, markdown: false, reason: "empty" };
  if (/```/.test(text)) return { mode, markdown: false, reason: "code-blocks-are-safer-as-text" };
  if (/^\s*\|.*\|/m.test(text)) return { mode, markdown: true, reason: "table-converted-to-bullets" };
  if (text.length <= 160 && !MARKDOWN_HINT.test(text)) return { mode, markdown: false, reason: "short-plain-text" };
  if (MARKDOWN_HINT.test(text)) return { mode, markdown: true, reason: "structured-markdown" };
  if (text.length > 5000) return { mode, markdown: false, reason: "long-text-readability" };
  return { mode, markdown: false, reason: "plain-prose" };
}

export function renderLayout(content: string, mode: LayoutMode = "auto"): { chunks: string[]; markdown: boolean; decision: LayoutDecision } {
  const decision = chooseLayout(content, mode);
  return {
    chunks: decision.markdown ? chunkMarkdownReply(content) : chunkReply(content),
    markdown: decision.markdown,
    decision,
  };
}
