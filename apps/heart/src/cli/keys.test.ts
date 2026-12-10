import type { AiEntry } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { MemoryKeyStore } from "../secrets/keys";
import { runKeyCommand } from "./keys";

const KEY = "sk-test-0123456789abcdef";
const caps = {
  toolUse: true,
  contextWindow: 200_000,
  reasoning: true,
  sandbox: true,
  web: false,
  resume: true,
};
const ais: AiEntry[] = [
  {
    id: "remote-a",
    runtime: "acp",
    model: "m",
    family: "f",
    authKind: "apiKey",
    capabilities: caps,
    endpoint: { baseUrl: "https://api.example.com", urlEnv: "BASE", tokenEnv: "TOKEN" },
  },
  {
    id: "plan-b",
    runtime: "claude",
    model: "opus",
    family: "anthropic",
    authKind: "subscription",
    capabilities: caps,
  },
];

function run(argv: string[], secret = KEY) {
  const store = new MemoryKeyStore();
  const said: string[] = [];
  const done = runKeyCommand(argv, {
    store,
    ais: () => ais,
    readSecret: async () => secret,
    say: (l) => said.push(l),
  });
  return { done, store, said };
}

describe("boros key set", () => {
  it("stores the entered key in the key store without printing it", async () => {
    const { done, store, said } = run(["set", "remote-a"]);
    expect(await done).toBe(0);
    expect(await store.get("remote-a")).toBe(KEY);
    expect(said.join("\n")).not.toContain(KEY);
    expect(said.join("\n")).toContain("api.example.com");
  });

  it("refuses an AI that is not paid by API key", async () => {
    const { done, store } = run(["set", "plan-b"]);
    expect(await done).toBe(1);
    expect(await store.get("plan-b")).toBeNull();
  });

  it("refuses an unknown AI", async () => {
    const { done, said } = run(["set", "nope"]);
    expect(await done).toBe(1);
    expect(said[0]).toContain("no AI `nope`");
  });

  it("stores nothing when no key is entered", async () => {
    const { done, store } = run(["set", "remote-a"], "  \n");
    expect(await done).toBe(1);
    expect(await store.get("remote-a")).toBeNull();
  });

  it("prints the usage for anything else", async () => {
    const { done, said } = run(["get", "remote-a"]);
    expect(await done).toBe(1);
    expect(said[0]).toMatch(/^usage: boros key set/);
  });
});
