import { z } from "zod";
import { envName, toolName } from "./fields";

/** A package-manager cache that executors may write, one folder per project and tool. */
export const CacheDir = z.object({
  /** Environment variables that point the tool at the folder (several when its major versions differ). */
  env: z.array(envName).min(1),
  /**
   * Lock folders the tool insists on creating at a fixed path under /tmp, shared by every project (pnpm >= 11
   * ignores TMPDIR for them). `{uid}` is the user's id. Only folders directly under /tmp are allowed.
   */
  locks: z
    .array(
      z.string().regex(/^\/tmp\/[A-Za-z0-9._-]+(\{uid\}[A-Za-z0-9._-]*)?$/, "a folder directly under /tmp"),
    )
    .default([]),
});
export type CacheDir = z.infer<typeof CacheDir>;

/** `sandbox`: what agent sessions may reach and run, and their package caches. */
export const sandboxSection = z.object({
  allowedDomains: z.array(z.string()),
  allowedCommands: z.array(z.string()),
  /** tool -> cache folder under ~/.boros/stores/<project>/<tool>. */
  cacheDirs: z.record(toolName, CacheDir),
});
