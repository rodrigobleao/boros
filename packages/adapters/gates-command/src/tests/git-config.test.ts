import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type GateRequest, type GateSpec, GateSpecSchema } from "@boros/application";
import type { ExecSpec } from "@boros/jobs";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandGates } from "../command-gates.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-gates-git-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const home = join(folder, "home");
const configOfTheHome = join(home, ".gitconfig");
const configNamedElsewhere = join(folder, "named.gitconfig");
mkdirSync(home);
writeFileSync(configOfTheHome, "[boros]\n\tprobe = of the home\n");
writeFileSync(configNamedElsewhere, "[boros]\n\tprobe = named elsewhere\n");

beforeEach(() => {
  vi.stubEnv("HOME", home);
  vi.stubEnv("GIT_CONFIG_GLOBAL", undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const evidence = join(folder, "evidence");
const gates = new CommandGates(evidence, { slowestPollMs: 50 });

const gateOfCommand = (...command: string[]): GateSpec =>
  GateSpecSchema.parse({ name: "git", command, timeoutMs: 20_000 });

const asksGitForTheSetting = gateOfCommand("git", "config", "--get", "boros.probe");

const GIT_FOUND_NO_SUCH_SETTING = { kind: "failed", gate: "git", detail: "\nexit code 1", indexInRound: 0 };

const roundOfOneGate = (
  id: string,
  only: GateSpec,
  environment: Record<string, string> = {},
): GateRequest => ({
  ref: { stream: StreamIdSchema.parse("stream-1"), id: EffectIdSchema.parse(id) },
  workspace: { stream: StreamIdSchema.parse("stream-1"), path: folder },
  repository: "/repositories/shop.git",
  gates: [only],
  environment,
});

const outputOfTheGate = (request: GateRequest): string =>
  readFileSync(join(gates.folderOf(request.ref), "1-git", "output.log"), "utf8");

describe("git in a gate", () => {
  it("does not find a setting that only the config of the home holds", async () => {
    const outcome = await gates.runRound(roundOfOneGate("home", asksGitForTheSetting));
    expect(outcome).toMatchObject(GIT_FOUND_NO_SUCH_SETTING);
  });

  it("does not find a setting of the config that the environment of boros names", async () => {
    vi.stubEnv("GIT_CONFIG_GLOBAL", configNamedElsewhere);
    const outcome = await gates.runRound(roundOfOneGate("of-boros", asksGitForTheSetting));
    expect(outcome).toMatchObject(GIT_FOUND_NO_SUCH_SETTING);
  });

  it("reads the global config that the project names", async () => {
    const request = roundOfOneGate("of-the-project", asksGitForTheSetting, {
      GIT_CONFIG_GLOBAL: configNamedElsewhere,
    });
    expect(await gates.runRound(request)).toMatchObject({ kind: "passed" });
    expect(outputOfTheGate(request)).toBe("named elsewhere\n");
  });

  it("is told of an empty global config by a variable, which what holds the command is handed too", async () => {
    const handed: (string | undefined)[] = [];
    const wrap = () => (spec: ExecSpec) => {
      handed.push(spec.env["GIT_CONFIG_GLOBAL"]);
      return spec;
    };
    const held = new CommandGates(evidence, { slowestPollMs: 50, wrap });
    const told = gateOfCommand("node", "-e", "process.stdout.write(process.env.GIT_CONFIG_GLOBAL)");
    const request = roundOfOneGate("told", told);
    expect(await held.runRound(request)).toMatchObject({ kind: "passed" });
    expect(outputOfTheGate(request)).toBe("/dev/null");
    expect(handed).toEqual(["/dev/null"]);
  });

  it("changes nothing in what a round is asked, so a round under way is not started again", async () => {
    const request = roundOfOneGate("asked", asksGitForTheSetting, { STORE_DIR: "/caches/store" });
    await gates.runRound(request);
    const asked = readFileSync(join(gates.folderOf(request.ref), "1-git", "asked.json"), "utf8");
    expect(asked).toBe('[["git","config","--get","boros.probe"],20000,{"STORE_DIR":"/caches/store"},null]');
  });
});
