import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Policy, PolicyHashSchema } from "@boros/kernel";
import { afterAll, describe, expect, it } from "vitest";
import { policyHashOf } from "../policy-hash.ts";
import { loadSettings, settingsFrom } from "../settings.ts";

const folder = mkdtempSync(join(tmpdir(), "boros-policy-hash-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const WRITTEN = `maxConcurrentStreams: 3
routes:
  implement: { runtime: claude, model: claude-sonnet-5-5, effort: medium }
  review: { runtime: claude, model: claude-opus-5-5, effort: high }
budget: { runUsd: 5, streamUsd: 10 }
`;

const WRITTEN_IN_ANOTHER_ORDER = `# The same policy, laid out in another way.
budget:
  streamUsd: 10
  runUsd: 5
routes:
  review:
    effort: high
    model: claude-opus-5-5
    runtime: claude
  implement:
    effort: medium
    model: claude-sonnet-5-5
    runtime: claude
maxConcurrentStreams: 3
`;

function policyInFile(name: string, content: string): Policy {
  const file = join(folder, name);
  writeFileSync(file, content);
  return loadSettings(folder, file).policy;
}

function policyWithContenders(...models: string[]): Policy {
  const compete = models.map((model) => ({ runtime: "claude", model }));
  return settingsFrom({ routes: { implement: { runtime: "claude" }, compete } }).policy;
}

describe("the hash of a policy", () => {
  it("is the same for a file that is read twice", () => {
    const once = policyHashOf(policyInFile("read-twice.yaml", WRITTEN));
    const again = policyHashOf(loadSettings(folder, join(folder, "read-twice.yaml")).policy);

    expect(again).toBe(once);
    expect(PolicyHashSchema.safeParse(once).success).toBe(true);
  });

  it("is the same for a file that says the same in another order and layout", () => {
    expect(policyHashOf(policyInFile("reordered.yaml", WRITTEN_IN_ANOTHER_ORDER))).toBe(
      policyHashOf(policyInFile("ordered.yaml", WRITTEN)),
    );
  });

  it("does not depend on the order of the keys of the parsed policy, at any depth", () => {
    const policy = policyInFile("parsed.yaml", WRITTEN);
    const { maxConcurrentStreams, ...others } = policy;
    const { runtime, ...rest } = policy.routes.implement;
    const { implement: _implement, ...routes } = policy.routes;
    const outside: Policy = { ...others, maxConcurrentStreams };
    const inside: Policy = { ...policy, routes: { ...routes, implement: { ...rest, runtime } } };

    for (const reordered of [outside, inside]) {
      expect(reordered).toEqual(policy);
      expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(policy));
      expect(policyHashOf(reordered)).toBe(policyHashOf(policy));
    }
  });

  it.each([
    ["model", "claude-sonnet-5-5", "claude-haiku-5-5"],
    ["effort", "effort: medium", "effort: low"],
  ])("is another one when the %s of a route is another", (what, before, after) => {
    const changed = policyInFile(`other-${what}.yaml`, WRITTEN.replace(before, after));

    expect(policyHashOf(changed)).not.toBe(policyHashOf(policyInFile("before.yaml", WRITTEN)));
  });

  it("is the one that a policy written before the route of an interview had, until it names that route", () => {
    const policy = policyInFile("no-interview.yaml", WRITTEN);
    const routesReadBefore: Policy["routes"] = {
      implement: { runtime: "claude", model: "claude-sonnet-5-5", effort: "medium" },
      review: { runtime: "claude", model: "claude-opus-5-5", effort: "high" },
      compete: [],
    };
    expect(policy.routes).toStrictEqual(routesReadBefore);
    expect(policyHashOf(policy)).toBe(policyHashOf({ ...policy, routes: routesReadBefore }));

    const naming = WRITTEN.replace("routes:\n", "routes:\n  interview: { runtime: claude }\n");
    expect(policyHashOf(policyInFile("interview.yaml", naming))).not.toBe(policyHashOf(policy));
  });

  it("is the one that a policy had before a pattern could be marked, until one of its patterns is", () => {
    const written = `${WRITTEN}risk:
  rules: [{ tier: T3, paths: ["infra/**", "apps/shop/**"] }]
  judges: { paths: ["checks/**"], tests: ["*.proof.ts"] }
`;
    const policy = policyInFile("plain-patterns.yaml", written);
    const riskReadBefore: Policy["risk"] = {
      otherwise: "T1",
      rules: [{ paths: ["infra/**", "apps/shop/**"], tier: "T3" }],
      largeChangeLines: 400,
      autonomy: "T2",
      judges: {
        tier: "T2",
        testsTier: "T2",
        trunkTestsTier: "T2",
        paths: ["checks/**"],
        tests: ["*.proof.ts"],
      },
      content: {
        tier: "T2",
        kinds: ["removes-validation", "authentication", "cryptography", "outside-call"],
      },
    };
    expect(policy.risk).toStrictEqual(riskReadBefore);
    expect(policyHashOf(policy)).toBe(policyHashOf({ ...policy, risk: riskReadBefore }));

    const marking = written.replace('"apps/shop/**"', '{ path: "apps/shop/**", toCome: true }');
    expect(policyHashOf(policyInFile("marked-pattern.yaml", marking))).not.toBe(policyHashOf(policy));
  });

  it("is the one that a policy had before the rounds of checks could be sent in order, until it says so", () => {
    const written = `${WRITTEN}gates: { rerunsOnFailure: 2 }\n`;
    const policy = policyInFile("no-order-of-rounds.yaml", written);
    const gatesReadBefore: Policy["gates"] = { rerunsOnFailure: 2, shortMendLines: 5 };
    expect(policy.gates).toStrictEqual(gatesReadBefore);
    expect(policyHashOf(policy)).toBe(policyHashOf({ ...policy, gates: gatesReadBefore }));

    const ordering = written.replace("rerunsOnFailure: 2", "rerunsOnFailure: 2, sendChecksInOrder: true");
    expect(policyHashOf(policyInFile("order-of-rounds.yaml", ordering))).not.toBe(policyHashOf(policy));
  });

  it("is the one that a policy had before streams could enter together, until two may", () => {
    const hashOf = (name: string, more: string) => policyHashOf(policyInFile(name, `${WRITTEN}${more}`));
    const leftOut = hashOf("one-at-a-time.yaml", "");
    const readBefore: Policy = { ...policyInFile("before-entries-together.yaml", WRITTEN) };
    expect(Reflect.deleteProperty(readBefore, "streamsEnteringTogether")).toBe(true);
    expect(readBefore).not.toHaveProperty("streamsEnteringTogether");
    expect(leftOut).toBe(policyHashOf(readBefore));
    expect(hashOf("said-one.yaml", "streamsEnteringTogether: 1\n")).toBe(leftOut);
    const ofMore = [2, 3].map((number) => hashOf(`${number}.yaml`, `streamsEnteringTogether: ${number}\n`));
    expect(new Set([leftOut, ...ofMore]).size).toBe(3);
  });

  it("is another one when the contenders take their turns in another order", () => {
    expect(policyHashOf(policyWithContenders("one", "two"))).not.toBe(
      policyHashOf(policyWithContenders("two", "one")),
    );
  });
});
