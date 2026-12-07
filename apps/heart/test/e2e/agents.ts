import { FakeAdapter } from "../../src/runtimes/fake";
import type { AgentSession, RuntimeAdapter, StartOptions } from "../../src/runtimes/types";

export const PROJECT = "demo";
export const CARD = "DEMO-1";
export const CHANGED_FILE = "src/greeting.ts";
export const CHANGE = 'export const greeting = "hello";';
export const ANSWER = "Greeting language: English";

const block = (kind: string, content: unknown): string => `\`\`\`${kind}\n${JSON.stringify(content)}\n\`\`\``;

const createProject = block("boros-action", {
  action: "create_project",
  slug: PROJECT,
  name: "Demo",
  repos: [{ name: "app", description: "A demo app", agents: "# Demo\n" }],
});

const questions = block("boros-questions", {
  groups: [
    {
      title: "Greeting",
      questions: [
        {
          id: "language",
          text: "Which language does the greeting use?",
          options: [{ label: "English" }, { label: "Portuguese" }],
          recommended: 0,
          reason: "It is the project's language",
        },
      ],
    },
  ],
});

const createCards = block("boros-action", {
  action: "create_cards",
  cards: [
    {
      id: CARD,
      title: "Add a greeting",
      repo: "app",
      type: "feat",
      risk: "low",
      version: "v1",
      skills: [],
      dependsOn: [],
      consumes: [],
      produces: [],
      writeScope: ["src/**"],
      tokenBudget: 300_000,
      acceptance: ["The greeting is exported"],
    },
  ],
});

export interface AgentOptions {
  /** The fang never answers: it is still working when the heart goes away. */
  holdFang?: boolean;
  /** How many fang turns the runtime refuses because its quota is used up. */
  refusals?: number;
}

/** The scripted agents of the path: global head, project head, fang and reviewer, on the fake runtime. */
export class Agents implements RuntimeAdapter {
  readonly id = "fake" as const;
  /** Everything the project's head was sent. */
  readonly headInputs: string[] = [];
  /** Turns the held fang was sent and has not answered. */
  held = 0;
  refused = 0;
  private readonly fake: FakeAdapter;

  constructor(private readonly options: AgentOptions = {}) {
    this.fake = new FakeAdapter({
      writes: { [CHANGED_FILE]: `${CHANGE}\n` },
      quota: (opts) => {
        if (opts.level !== "executor" || this.refused >= (options.refusals ?? 0)) return undefined;
        this.refused++;
        // Far away: only the periodic retry can wake the card within the test.
        return { resetsAt: new Date(Date.now() + 3_600_000).toISOString() };
      },
      respond: (opts, text) => this.reply(opts, text),
    });
  }

  status() {
    return this.fake.status();
  }

  start(opts: StartOptions): AgentSession {
    const session = this.fake.start(opts);
    if (opts.level !== "executor" || !this.options.holdFang) return session;
    return {
      ...session,
      send: () => {
        this.held++;
      },
    };
  }

  private reply(opts: StartOptions, text: string): string {
    if (opts.level === "investigator") return block("boros-verdict", { verdict: "approve", findings: [] });
    if (opts.level === "executor")
      return block("boros-report", { status: "done", summary: "Added the greeting." });
    // Planners: the global head hatches the project; the project's head interviews, then writes the card.
    if (text.includes("I want a new app")) return createProject;
    this.headInputs.push(text);
    return text.includes(ANSWER) ? createCards : questions;
  }
}
