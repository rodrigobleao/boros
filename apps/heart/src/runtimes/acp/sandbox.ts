import { mkdirSync, realpathSync } from "node:fs";
import type { AcpRuntimeConfig } from "@boros/shared";
import { expandHome } from "../../paths";
import { type SandboxPolicy, seatbeltProfile } from "../../sandbox/policy";
import { startDomainProxy } from "./proxy";

/** A command as the sandbox runs it: the program, its arguments and the variables it adds to the environment. */
export interface Launch {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** The OS sandbox of one ACP session: the agent and every terminal it opens run through `wrap`. */
export interface AcpSandbox {
  wrap(command: string, args: string[]): Launch;
  close(): void;
}

export type AcpSandboxFactory = (policy: SandboxPolicy, config: AcpRuntimeConfig) => Promise<AcpSandbox>;

/** Proxy variables most tools read (curl, git, npm, Node and Bun fetch); local addresses never go through it. */
export function proxyEnv(port: number): Record<string, string> {
  const url = `http://127.0.0.1:${port}`;
  const env: Record<string, string> = {
    NO_PROXY: "localhost,127.0.0.1,::1",
    no_proxy: "localhost,127.0.0.1,::1",
  };
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) {
    env[name] = url;
    env[name.toLowerCase()] = url;
  }
  return env;
}

/** A folder resolved, created if missing (Seatbelt matches resolved paths). */
function realDir(dir: string): string {
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
}

/**
 * What the agent process may write: the policy's writable folders, the agent's own state folders and the session's
 * temporary folder (the runtime itself writes there, as Claude Code does with its own).
 */
export function agentWritable(policy: SandboxPolicy, config: Pick<AcpRuntimeConfig, "stateDirs">): string[] {
  const own = [...config.stateDirs.map(expandHome), ...(policy.env.TMPDIR ? [policy.env.TMPDIR] : [])];
  return [...new Set([...policy.writable, ...own.map(realDir)])];
}

/**
 * The Seatbelt profile of an ACP session: boros's file rules (writes only to `writable`, no read of the denied paths)
 * and no network but the loopback, where the domain proxy listens.
 */
export function acpProfile(policy: SandboxPolicy, writable: string[]): string {
  return [
    seatbeltProfile({ ...policy, writable }),
    "(deny network-outbound)",
    '(allow network-outbound (remote ip "localhost:*"))',
  ].join("\n");
}

/**
 * The default sandbox: macOS Seatbelt (`sandbox-exec`) plus a proxy that only reaches the session's allowed domains
 * and the agent's own. It fails closed: anywhere else the session does not start.
 */
export const seatbeltSandbox: AcpSandboxFactory = async (policy, config) => {
  if (process.platform !== "darwin")
    throw new Error("the acp runtime needs macOS sandbox-exec to isolate its agent; none on this system");
  const profile = acpProfile(policy, agentWritable(policy, config));
  const proxy = await startDomainProxy([...policy.allowedDomains, ...config.domains]);
  return {
    wrap: (command, args) => ({
      command: "/usr/bin/sandbox-exec",
      args: ["-p", profile, command, ...args],
      env: proxyEnv(proxy.port),
    }),
    close: () => proxy.close(),
  };
};
