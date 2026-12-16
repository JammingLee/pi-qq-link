import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { QqInbound } from "./security.ts";
import type { ReminderScheduler } from "./scheduler.ts";

export function createReminderToolExtension(scheduler: ReminderScheduler, msg: QqInbound): ExtensionFactory {
  return (pi) => {
    pi.registerTool({
      name: "qq_remind",
      label: "创建 QQ 定时任务",
      description: "为当前 QQ 用户创建提醒或定时任务。用户说“提醒我”“明天几点叫我”“每天”等时间相关请求时使用。at 使用本地 ISO 时间，delaySec 使用相对秒数；mode=prompt 会按点执行 Pi 任务并回复结果，mode=message 只发送提醒文字。",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "提醒内容或要执行的 Pi 任务" },
          at: { type: "string", description: "本地时间，例如 2026-12-10T09:00:00+08:00" },
          delaySec: { type: "number", description: "多少秒后执行，与 at 二选一" },
          mode: { type: "string", enum: ["message", "prompt"], description: "message=发送文字，prompt=执行 Pi 任务" },
          repeat: { type: "string", enum: ["none", "daily", "weekly", "monthly", "interval"], description: "重复周期" },
          intervalSec: { type: "number", description: "repeat=interval 时的间隔秒数，至少 60" },
          timeZone: { type: "string", description: "显示时区，例如 Asia/Shanghai" },
          until: { type: "string", description: "截止时间 ISO，超过后停止" },
          missedPolicy: { type: "string", enum: ["run", "skip"], description: "错过执行策略：立即补跑或跳过" },
        },
        required: ["text"],
        additionalProperties: false,
      },
      async execute(_id, params: any) {
        const at = params.at ? new Date(String(params.at)).getTime() : Date.now() + Number(params.delaySec || 0) * 1000;
        const reminder = scheduler.add({ kind: msg.kind, conversationOpenid: msg.conversationOpenid, authorOpenid: msg.authorOpenid, text: String(params.text || ""), at, mode: params.mode === "prompt" ? "prompt" : "message", repeat: params.repeat || "none", intervalSec: params.intervalSec ? Number(params.intervalSec) : undefined, timeZone: params.timeZone ? String(params.timeZone) : undefined, until: params.until ? new Date(String(params.until)).getTime() : undefined, missedPolicy: params.missedPolicy === "skip" ? "skip" : "run" });
        return { content: [{ type: "text", text: `已创建定时任务 ${reminder.id}：${new Date(reminder.at).toLocaleString("zh-CN")}｜${reminder.mode === "prompt" ? "执行任务" : "发送提醒"}｜${reminder.repeat}` }], details: { id: reminder.id, at: reminder.at, repeat: reminder.repeat } };
      },
    });
  };
}
