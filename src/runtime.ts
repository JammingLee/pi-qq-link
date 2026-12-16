export const qqRuntime = {
  state: "starting" as "starting" | "connecting" | "ready" | "disconnected" | "error",
  lastError: null as string | null,
  activeSessions: 0,
  queuedMessages: 0,
};
