import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { credentialProgram } from "./credentials.ts";
import type { FakeAnswer } from "./fake-github.ts";
import type { StageOfChecks } from "./judging.ts";
import { API } from "./log-reading.ts";

const folders: string[] = [];

export function removePlayedStages(): void {
  vi.unstubAllGlobals();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
}

const NOT_FOUND: FakeAnswer = { status: 404, body: { message: "Not Found" } };

function answerAsResponse(answer: FakeAnswer): Response {
  if (answer === "silence") throw new TypeError("fetch failed");
  const { status, body = {}, headers = {} } = answer;
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
}

export function playStageOfChecks(): StageOfChecks {
  const calls: string[] = [];
  const github: StageOfChecks["github"] = {
    url: API,
    answer: () => undefined,
    asked: () => [...calls],
  };
  vi.stubGlobal("fetch", async (address: unknown, { method = "GET" }: { method?: string }) => {
    const path = String(address).slice(API.length);
    calls.push(`${method} ${path}`);
    return answerAsResponse(github.answer({ method, path, headers: {}, body: "" }) ?? NOT_FOUND);
  });
  const folder = mkdtempSync(join(tmpdir(), "boros-played-stage-"));
  folders.push(folder);
  return { github, helper: credentialProgram(folder, "a-secret-of-the-test") };
}
