import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { QqInbound } from "./security.ts";

export function createQQFormToolExtension(ask: ((question: string, options: string[], multiple: boolean, validation?: { type: string; pattern?: string }, timeoutSec?: number) => Promise<string[]>) | undefined, _msg: QqInbound): ExtensionFactory {
  return (pi) => {
    pi.registerTool({
      name: "qq_ask",
      label: "QQ 结构化提问",
      description: "在 QQ 中向用户提问并等待回答。需要选择、确认或补充信息时使用；options 为空时等待用户直接回复文字。multiple=true 时为多选，用户点击完成后返回。",
      parameters: {
        type: "object",
        properties: {
          question: { type: "string", description: "问题" },
          options: { type: "array", items: { type: "string" }, description: "选项，最多 4 个；为空时等待文字回复" },
          multiple: { type: "boolean", description: "是否多选" },
          validation: { type: "string", enum: ["nonempty", "number", "email", "regex"], description: "文字回答校验类型" },
          pattern: { type: "string", description: "validation=regex 时的正则表达式" },
          timeoutSec: { type: "number", description: "等待回答超时秒数，10-600" },
        },
        required: ["question"],
        additionalProperties: false,
      },
      async execute(_id, params: any) {
        if (!ask) throw new Error("QQ 表单未初始化");
        const options = Array.isArray(params.options) ? params.options.map(String) : [];
        const answers = await ask(String(params.question || ""), options, params.multiple === true, params.validation ? { type: String(params.validation), pattern: params.pattern ? String(params.pattern) : undefined } : undefined, params.timeoutSec ? Number(params.timeoutSec) : undefined);
        return { content: [{ type: "text", text: answers.length ? `用户回答：${answers.join("、")}` : "用户未在超时时间内回答。" }], details: { answers } };
      },
    });
  };
}
