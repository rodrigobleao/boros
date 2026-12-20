import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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

const createCards = ({ irreversible = false, backlog = false }: AgentOptions): string =>
  block("boros-action", {
    action: "create_cards",
    cards: [
      {
        id: CARD,
        // Publishing outside is an irreversible step: only such a card waits for the user (boros#156).
        title: irreversible ? "Publish the greeting to npm" : "Add a greeting",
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
        ...(backlog ? { backlog: "near-term", description: "Greet the user." } : {}),
      },
    ],
  });

export interface AgentOptions {
  /** The fang never answers: it is still working when the heart goes away. */
  holdFang?: boolean;
  /** How many fang turns the runtime refuses because its quota is used up. */
  refusals?: number;
  /** The refusals start at this turn of a fang's session (the first is 0). */
  refuseFromTurn?: number;
  /** The files a fang writes in its worktree, before it answers or hangs; the greeting by default. */
  writes?: Record<string, string>;
  /** The fang reports that it is blocked, after writing its files. */
  fangBlocks?: boolean;
  /** The reviewer never answers. */
  holdReview?: boolean;
  /** How many reviews ask for changes before one approves. */
  rejections?: number;
  /** The project head never answers an interview. */
  holdInterview?: boolean;
  /** The card the head creates takes an irreversible step (it publishes outside), so its merge waits for the user. */
  irreversible?: boolean;
  /** The head creates its card in the backlog, to be interviewed. */
  backlog?: boolean;
}

/** The scripted agents of the path: global head, project head, fang and reviewer, on the fake runtime. */
export class Agents implements RuntimeAdapter {
  readonly id = "fake" as const;
  /** Everything the project's head was sent. */
  readonly headInputs: string[] = [];
  /** Turns a held agent was sent and has not answered. */
  held = 0;
  refused = 0;
  /** Fang sessions started. */
  fangs = 0;
  private rejected = 0;
  private readonly fake: FakeAdapter;

  constructor(private readonly options: AgentOptions = {}) {
    this.fake = new FakeAdapter({
      writes: options.writes ?? { [CHANGED_FILE]: `${CHANGE}\n` },
      quota: (opts, _text, turn) => {
        if (opts.level !== "executor" || this.refused >= (options.refusals ?? 0)) return undefined;
        if (turn < (options.refuseFromTurn ?? 0)) return undefined;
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
    if (opts.level === "executor") this.fangs++;
    return {
      ...session,
      send: (text) => {
        if (!this.holds(opts, text)) return session.send(text);
        // A fang that hangs has done part of its work: it is in the worktree, not committed.
        if (opts.level === "executor")
          for (const [file, content] of Object.entries(this.options.writes ?? {})) {
            const path = join(opts.cwd, file);
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(path, content);
          }
        this.held++;
      },
    };
  }

  private holds(opts: StartOptions, text: string): boolean {
    if (opts.level === "executor") return this.options.holdFang === true;
    if (opts.level === "investigator") return this.options.holdReview === true;
    return this.options.holdInterview === true && text.includes(`lick ${CARD}`);
  }

  private reply(opts: StartOptions, text: string): string {
    if (opts.level === "investigator") {
      if (this.rejected >= (this.options.rejections ?? 0))
        return block("boros-verdict", { verdict: "approve", findings: [] });
      this.rejected++;
      // Blocking with evidence: only such a finding sends the card back (ADR 0048). The verifier gets a verdict back,
      // which it cannot read as an answer, so the finding goes on to the fang.
      return block("boros-verdict", {
        verdict: "changes",
        findings: [
          {
            severity: "blocking",
            file: "README.md",
            summary: "Name the greeting",
            evidence: "README.md has no greeting",
          },
        ],
      });
    }
    if (opts.level === "executor")
      return block(
        "boros-report",
        this.options.fangBlocks
          ? { status: "blocked", summary: "The greeting's wording is missing." }
          : { status: "done", summary: "Added the greeting." },
      );
    // Planners: the global head hatches the project; the project's head interviews, then writes the card.
    if (text.includes("I want a new app")) return createProject;
    this.headInputs.push(text);
    return text.includes(ANSWER) ? createCards(this.options) : questions;
  }
}
