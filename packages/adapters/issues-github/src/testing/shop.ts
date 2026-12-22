import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Notice, NoticeSchema, type ProjectConfig, ProjectConfigSchema } from "@boros/application";
import type { z } from "zod";
import { type CredentialProgram, credentialProgram } from "./credentials.ts";
import { FakeGitHub } from "./fake-github.ts";

/** The repository whose issues the shop of these tests reads. */
export const REPOSITORY = "acme/shop";

/** A shop whose work is asked in the issues of its repository, by ana, under the label `boros`. */
export function shopWith(program: readonly string[], more: object = {}): ProjectConfig {
  return ProjectConfigSchema.parse({
    id: "shop",
    organization: "acme",
    repository: "/repositories/shop.git",
    remote: { url: "https://github.com/acme/shop.git", credentials: program },
    issues: { repository: REPOSITORY, label: "boros", authors: ["ana"] },
    ...more,
  });
}

/** A project that names no issues. */
export const BLOG: ProjectConfig = ProjectConfigSchema.parse({
  id: "blog",
  organization: "acme",
  repository: "/repositories/blog.git",
});

export type Stage = {
  readonly github: FakeGitHub;
  readonly helper: CredentialProgram;
  readonly project: ProjectConfig;
  /** A folder of its own, for what a test writes. */
  readonly folder: string;
};

/**
 * Starts a server that plays GitHub and writes a credential program that hands over its secret,
 * for each test that asks. `close` ends every server and removes every folder that was made.
 */
export function stages(): { open(): Promise<Stage>; close(): Promise<void> } {
  const opened: Stage[] = [];
  return {
    open: async () => {
      const folder = mkdtempSync(join(tmpdir(), "boros-issues-"));
      const github = await FakeGitHub.start();
      const helper = credentialProgram(folder, github.token);
      const stage = { github, helper, project: shopWith(helper.program), folder };
      opened.push(stage);
      return stage;
    },
    close: async () => {
      for (const { github, folder } of opened.splice(0)) {
        await github.close();
        rmSync(folder, { recursive: true, force: true });
      }
    },
  };
}

const USAGE = {
  inputTokens: 10,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 5,
  costMicroUsd: 100,
  durationMs: 9,
  turns: 2,
};

/** What a test says of a notice, in plain values: at least the stream and how it ended. */
export type NoticeParts = Partial<z.input<typeof NoticeSchema>> & {
  readonly stream: string;
  readonly ending: Notice["ending"];
};

/** The notice that a stream of the shop reached the trunk, or stopped, with what a test says of it. */
export function noticeOf(parts: NoticeParts): Notice {
  return NoticeSchema.parse({
    id: "effect-1",
    organization: "acme",
    project: "shop",
    sessions: 2,
    usage: USAGE,
    at: 1_766_000_000_000,
    ...parts,
  });
}
