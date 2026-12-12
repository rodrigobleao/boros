import { z } from "zod";
import { ciFailure } from "../github/ci-log";
import { projectsOf } from "./scope";
import { defineTool } from "./types";

const inspectCi = defineTool({
  name: "inspect_ci",
  description:
    "Show why CI failed: the failed jobs and steps with the masked tail of their logs. target card: the card's branch; pr: a pull request by number; default: a repository's default branch.",
  input: {
    project: z
      .string()
      .max(80)
      .optional()
      .describe("The project's slug; a project's own session may leave it out."),
    target: z.enum(["card", "pr", "default"]).default("card"),
    card: z.string().max(40).optional().describe("The card id, for target card."),
    pr: z.number().int().positive().optional().describe("The pull request number, for target pr."),
    repo: z.string().max(80).optional().describe("The repository's name, for target default."),
  },
  async run(ctx, input) {
    const reach = projectsOf(ctx, input.project);
    if (typeof reach === "string") return reach;
    if (!ctx.ciJobs) return "CI logs are not readable here.";
    const slug = reach.project;
    if (slug === null) return "Name the project: this session reads every project.";
    let jobs: Awaited<ReturnType<NonNullable<typeof ctx.ciJobs>>>;
    if (input.target === "default") {
      jobs = await ctx.ciJobs(slug, { kind: "default", repo: input.repo ?? null });
    } else {
      const cards = ctx.cards.list(slug).map((c) => c.card);
      const record = (id: string): { number?: number; branch?: string } => {
        try {
          return JSON.parse(ctx.db.kvGet(`pr:${slug}/${id}`) || "{}") as { number?: number; branch?: string };
        } catch {
          return {};
        }
      };
      const card =
        input.target === "card"
          ? cards.find((c) => c.id === input.card)
          : cards.find((c) => record(c.id).number === input.pr);
      if (!card)
        return input.target === "card"
          ? input.card
            ? `No card ${input.card} in project ${slug}.`
            : "Give the card id."
          : input.pr
            ? `No card of project ${slug} has pull request #${input.pr}.`
            : "Give the pull request number.";
      const branch = record(card.id).branch || ctx.db.kvGet(`branch:${slug}/${card.id}`);
      if (!branch) return `${card.id} has no branch recorded yet.`;
      jobs = await ctx.ciJobs(slug, { kind: "branch", card, branch });
    }
    const failure = ciFailure(jobs);
    return `${failure.summary}\n\n${failure.details}`;
  },
});

export const ciTools = [inspectCi];
