import { z } from "zod";
import type { BorosPaths } from "../../src/paths";
import type { AgentOptions } from "../e2e/agents";

/** What the killed process is started with. The environment it inherits holds the git configuration. */
export interface ProcessConfig {
  paths: BorosPaths;
  /** The folder of the bare repositories. */
  repos: string;
  /** The file GitHub's cards, pull requests and comments are kept in. */
  github: string;
  agents: AgentOptions;
  hold: { checks?: boolean; comments?: boolean };
}

/** Parent to child: a request to the app's routes, or a question about the scripted agents. */
export const Ask = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("request"), id: z.number(), path: z.string(), body: z.unknown().optional() }),
  z.object({ kind: z.literal("agents"), id: z.number() }),
]);
export type Ask = z.infer<typeof Ask>;

export const AgentsView = z.object({
  held: z.number(),
  refused: z.number(),
  fangs: z.number(),
  headInputs: z.array(z.string()),
});
export type AgentsView = z.infer<typeof AgentsView>;

/** Child to parent. */
export const Answer = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ready") }),
  z.object({ kind: z.literal("response"), id: z.number(), status: z.number(), text: z.string() }),
  z.object({ kind: z.literal("agents"), id: z.number(), agents: AgentsView }),
]);
export type Answer = z.infer<typeof Answer>;
