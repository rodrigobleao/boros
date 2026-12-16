import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { CodexAdapter, codexArgs } from "./codex";
import type { AppServerConnection } from "./codex-limits";
import { readCodexModels } from "./codex-models";
import type { StartOptions } from "./types";

function connection(lines: string[]): () => AppServerConnection {
  return () => ({
    send: () => {},
    close: () => {},
    lines: (async function* () {
      for (const l of lines) yield l;
    })(),
  });
}

/** A stand-in `codex`: `--version` prints a version, `login status` prints `login` and exits with `code`. */
function launcher(login: string, code: number): string {
  const dir = tempDir("codex-launcher");
  const script = join(dir, "codex");
  writeFileSync(
    script,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "codex-cli 9.9.9"; exit 0; fi\nif [ "$1" = "login" ]; then echo "${login}"; exit ${code}; fi\nexit 2\n`,
  );
  chmodSync(script, 0o755);
  return script;
}

const models = connection([
  JSON.stringify({ id: 1, result: {} }),
  JSON.stringify({ id: 2, result: { data: [{ id: "a", model: "gpt-5.1" }, { id: "gpt-5-codex" }] } }),
]);

describe("codex models", () => {
  it("reports the models app-server lists as reported", async () => {
    expect(await readCodexModels(models, 1000)).toEqual({
      models: { ids: ["gpt-5.1", "gpt-5-codex"], source: "reported" },
      reason: null,
    });
  });

  it("follows the server cursor and combines pages without duplicates", async () => {
    const connect = connection([
      JSON.stringify({ id: 2, result: { data: [{ id: "a" }], nextCursor: "more" } }),
      JSON.stringify({ id: 3, result: { data: [{ id: "a" }, { model: "b" }] } }),
    ]);
    const sent: unknown[] = [];
    const result = await readCodexModels(() => ({ ...connect(), send: (msg) => sent.push(msg) }));
    expect(sent).toContainEqual({ id: 3, method: "model/list", params: { cursor: "more" } });
    expect(result.models?.ids).toEqual(["a", "b"]);
  });

  it("rejects a list with invalid model identifiers", async () => {
    const result = await readCodexModels(connection([JSON.stringify({ id: 2, result: { data: [{}] } })]));
    expect(result.models).toBeNull();
    expect(result.reason).toMatch(/unknown shape/);
  });

  it("gives no models and a reason when the method is refused", async () => {
    const r = await readCodexModels(
      connection([JSON.stringify({ id: 2, error: { message: "method not found" } })]),
      1000,
    );
    expect(r.models).toBeNull();
    expect(r.reason).toMatch(/method not found/);
  });

  it("gives no models and a reason when the server stays silent", async () => {
    const silent = (): AppServerConnection => ({
      send: () => {},
      close: () => {},
      lines: (async function* () {
        await new Promise(() => {});
        yield "";
      })(),
    });
    const r = await readCodexModels(silent, 20);
    expect(r.models).toBeNull();
    expect(r.reason).toMatch(/did not answer/);
  });

  it("gives no models and a reason when the server ends", async () => {
    const r = await readCodexModels(connection([]), 1000);
    expect(r.models).toBeNull();
    expect(r.reason).toMatch(/ended/);
  });

  it("gives no models and a reason for an unknown shape", async () => {
    const r = await readCodexModels(connection([JSON.stringify({ id: 2, result: { other: 1 } })]), 1000);
    expect(r.models).toBeNull();
    expect(r.reason).toMatch(/unknown shape/);
  });
});

describe("codex status", () => {
  const status = (login: string, code: number, connect = models) =>
    new CodexAdapter({ command: launcher(login, code), connect }).status();

  it("reports a ChatGPT login and the listed models", async () => {
    const s = await status("Logged in using ChatGPT", 0);
    expect(s).toMatchObject({
      installed: true,
      version: "codex-cli 9.9.9",
      login: "chatgpt",
      loginDetail: "Logged in using ChatGPT",
      models: { ids: ["gpt-5.1", "gpt-5-codex"], source: "reported" },
    });
  });

  it("reports an API key login", async () => {
    const s = await status("warning\nLogged in using an API key - sk-***", 0);
    expect(s.login).toBe("api_key");
    expect(s.loginDetail).toBe("Logged in using an API key");
  });

  it("reports a signed-out Codex", async () => {
    expect((await status("Not logged in", 1)).login).toBe("signed_out");
  });

  it("reports an unknown login when the command fails", async () => {
    const s = await status("boom", 2);
    expect(s.login).toBe("unknown");
    expect(s.loginDetail).toBe("boom");
  });

  it("keeps the models null with a reason when Codex cannot list them", async () => {
    const s = await status("Logged in using ChatGPT", 0, connection([]));
    expect(s.models).toBeNull();
    expect(s.modelsReason).toMatch(/ended/);
  });
});

describe("codexArgs model and effort", () => {
  const base = (over: Partial<StartOptions>): StartOptions => ({
    cwd: "/w",
    model: "default",
    level: "planner",
    instructions: "",
    readDirs: [],
    skillDirs: [],
    sandbox: {
      writable: [],
      deniedReads: [],
      allowedDomains: [],
      readable: [],
      allowedCommands: [],
      allowCommands: false,
      env: {},
    },
    allowWebSearch: false,
    ...over,
  });

  it("passes the model and the reasoning effort", () => {
    const args = codexArgs(base({ model: "gpt-5.1", effort: "high" }), null, "go");
    expect(args).toContain("-m");
    expect(args[args.indexOf("-m") + 1]).toBe("gpt-5.1");
    expect(args).toContain('model_reasoning_effort="high"');
  });

  it("does not pass an effort Codex does not accept", () => {
    expect(codexArgs(base({ effort: "max" }), null, "go").join(" ")).not.toContain("model_reasoning_effort");
  });

  it("passes no -m for the default model", () => {
    expect(codexArgs(base({ model: "default" }), null, "go")).not.toContain("-m");
  });
});
