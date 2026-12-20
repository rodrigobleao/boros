import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Project, Settings } from "@boros/shared";

/**
 * Builds what each session is told: boros's own rules from the brain, plus the card or project facts. The
 * project's rules are never copied here; the runtime reads them from the repository like any coding agent. Stable parts come first, in a fixed order, so the prompt prefix stays cacheable.
 */
export class Instructions {
  constructor(private readonly brainDir: string) {}

  private read(rel: string): string {
    const p = join(this.brainDir, rel);
    return existsSync(p) ? readFileSync(p, "utf8").trim() : "";
  }

  version(): string {
    const changelog = this.read("CHANGELOG.md");
    return /##\s*\[?(\d+\.\d+\.\d+)/.exec(changelog)?.[1] ?? "0.0.0";
  }

  private settingsSummary(s: Settings): string {
    return [
      `- Ask at most ${s.interview.maxQuestionsPerRound} questions per round.`,
      `- Default card token budget: ${s.cards.defaultTokenBudget}.`,
      "- Only a card whose step is irreversible (a change to brain/constitution.md, a data deletion, spending money, publishing outside) waits for the user's approval before merge; every other card merges without it, whatever its risk.",
    ].join("\n");
  }

  /**
   * The project chat. The project's own rules (CLAUDE.md, AGENTS.md, .claude/) are loaded natively by the
   * runtime from the repository; boros only adds its own rules and what it knows about the project.
   */
  head(project: Project, settings: Settings, context: string, memory = ""): string {
    return [
      this.read("constitution.md"),
      this.read("head.md"),
      memory,
      `## Current settings\n${this.settingsSummary(settings)}`,
      `## Project: ${project.name} (${project.slug})\n${context}`,
    ]
      .filter(Boolean)
      .join("\n\n---\n\n");
  }

  global(projects: Project[], memory = ""): string {
    return [
      this.read("constitution.md"),
      this.read("global.md"),
      memory,
      `## Projects\n${projects.map((p) => `- ${p.slug}: ${p.name} (${p.repos.map((r) => r.github).join(", ")})`).join("\n") || "(none yet)"}`,
    ]
      .filter(Boolean)
      .join("\n\n---\n\n");
  }

  fang(brief: string): string {
    return [this.read("constitution.md"), this.read("protocols/fang.md"), brief]
      .filter(Boolean)
      .join("\n\n---\n\n");
  }

  /** A research session (ADR 0025): answers a fang's question so the card goes on without waiting for the user. */
  research(brief: string): string {
    return [this.read("constitution.md"), this.read("protocols/research.md"), brief]
      .filter(Boolean)
      .join("\n\n---\n\n");
  }

  /**
   * The judge: answers a fang's or an interview's questions instead of the user. It gets the project's facts here and
   * the question in its message; never a fang's transcript.
   */
  judge(projectFacts: string): string {
    return [this.read("constitution.md"), this.read("protocols/judge.md"), `## Project\n${projectFacts}`]
      .filter(Boolean)
      .join("\n\n---\n\n");
  }

  /** A rescue session (ADR 0014): the user's own supervised fix, outside the card flow. */
  rescue(project: Project, goal: string, logsDir: string): string {
    return [
      this.read("constitution.md"),
      this.read("protocols/rescue.md"),
      `## Project: ${project.name} (${project.slug})\nRepositories: ${project.repos.map((r) => `${r.name} (${r.github})`).join(", ")}.\nThe heart's logs are in ${logsDir} (ask the user to paste lines if you cannot read them).`,
      `## What the user asked\n${goal}`,
    ].join("\n\n---\n\n");
  }

  chew(brief: string, diff: string): string {
    return [
      this.read("constitution.md"),
      this.read("protocols/chew.md"),
      brief,
      `## Diff under review\n\`\`\`diff\n${diff.slice(0, 200_000)}\n\`\`\``,
    ]
      .filter(Boolean)
      .join("\n\n---\n\n");
  }

  /** The review's verifier (ADR 0048): checks the reviewer's blocking findings against the code, one by one. */
  verify(brief: string, diff: string, findings: string): string {
    return [
      this.read("constitution.md"),
      this.read("protocols/verify.md"),
      brief,
      `## Diff under review\n\`\`\`diff\n${diff.slice(0, 200_000)}\n\`\`\``,
      `## Findings to verify\n${findings}`,
    ]
      .filter(Boolean)
      .join("\n\n---\n\n");
  }
}
