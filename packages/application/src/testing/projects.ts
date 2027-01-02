import { type Policy, PolicySchema } from "@boros/kernel";
import { type ProjectConfig, ProjectConfigSchema, type ProjectDirectory } from "../project/project.ts";

/** The policy and the project that the tests of the application work with, and a directory of projects. */

/** The defaults of the policy, with a runtime that exists only in tests. */
export const TEST_POLICY: Policy = PolicySchema.parse({ routes: { implement: { runtime: "fake" } } });

export function letEnterTogether(streamsEnteringTogether: number, policy: Policy = TEST_POLICY): Policy {
  return PolicySchema.parse({ ...policy, streamsEnteringTogether });
}

export const FORECAST_OF_TEST_POLICY = { costMicroUsd: 50_000_000, basis: "policy", streams: 0 };

/**
 * The same policy without a new plan of what is left: a stream whose step nothing finished is
 * parked there. For the tests of what a parked stream is, and of what is done with it afterwards.
 */
export const NO_REPLAN_POLICY: Policy = PolicySchema.parse({ ...TEST_POLICY, replan: { times: 0 } });

export const TEST_PROJECT: ProjectConfig = ProjectConfigSchema.parse({
  id: "shop",
  organization: "acme",
  repository: "/repositories/shop.git",
  gates: [{ name: "tests", command: ["run-the-tests"] }],
  // A reserved example domain: the world in memory records the notices and never sends them.
  notices: { url: "https://notices.example/shop" },
});

export function directoryOf(...projects: ProjectConfig[]): ProjectDirectory {
  return { find: (id) => projects.find((project) => project.id === id), all: () => projects };
}
