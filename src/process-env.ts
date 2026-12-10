/**
 * Environment for bridge-owned child processes.
 *
 * Pi extensions use process-wide singleton markers. A QQ daemon launched from
 * a Feishu-owned terminal must not inherit Feishu's marker, otherwise Feishu
 * mistakes the QQ RPC process for a duplicate instance and exits it.
 */
export const FOREIGN_SINGLETON_ENV = ["PI_FEISHU_DAEMON"] as const;

export function bridgeProcessEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of FOREIGN_SINGLETON_ENV) delete env[key];
  return { ...env, ...overrides };
}
