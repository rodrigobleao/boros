import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Card, type EventName, PREY_SLUG, type Project } from "@boros/shared";
import type { CardsBackend } from "../core/backend";
import { Git } from "../git";
import type { GitHub } from "../github/github";
import type { PreyService } from "../prey/service";
import type { References } from "../project/references";
import type { Projects } from "../projects";
import type { HeadAction, Lesson } from "../sessions/protocol";
import type { SettingsStore } from "../settings/store";

type Action<K extends HeadAction["action"]> = Extract<HeadAction, { action: K }>;

/**
 * Everything that creates or fetches something outside boros: new repositories (hatch), registering existing ones
 * (coil), read-only checkouts of reference implementations (strike, milk), and proposals to the prey. Not part
 * of orchestration: the heart only calls it when a head asks.
 */
export class Provisioner {
  constructor(
    private readonly d: {
      projects: Projects;
      settings: SettingsStore;
      backend: CardsBackend;
      references: References;
      prey: PreyService;
      github?: () => Promise<GitHub>;
      notify: (event: EventName, title: string, body: string, url?: string) => void;
      now: () => Date;
    },
  ) {}

  private root(): string {
    return this.d.settings.get().projects.root.replace(/^~/, process.env.HOME ?? "~");
  }

  /** coil: adopting a repository never changes it; boros only remembers where it is. */
  registerProject(action: Action<"register_project">): Project {
    const project: Project = { slug: action.slug, name: action.name, repos: action.repos };
    for (const r of project.repos)
      if (!existsSync(r.path)) throw new Error(`repository ${r.name} not found at ${r.path}`);
    this.d.projects.upsert(project);
    return project;
  }

  /** hatch: private repositories with standard agent files from day one. */
  async createProject(action: Action<"create_project">): Promise<Project> {
    if (!this.d.github) throw new Error("GitHub is not connected");
    const gh = await this.d.github();
    const root = this.root();
    const repos = [];
    for (const r of action.repos) {
      const name = action.repos.length === 1 ? action.slug : `${action.slug}-${r.name}`;
      const full = await gh.createPrivateRepo(name, r.description);
      const path = join(root, name);
      await new Git(root).run("clone", gh.cloneUrl(full), path);
      const git = new Git(path);
      writeFileSync(join(path, "AGENTS.md"), r.agents ?? `# ${action.name}\n\n${r.description}\n`);
      writeFileSync(join(path, "CLAUDE.md"), "@AGENTS.md\n");
      await git.commitAll("docs: add agent instructions");
      const pushed = await git.tryRun("push", "origin", "HEAD");
      if (!pushed.ok)
        this.d.notify("heart.problem", `Agent files of ${full} were not pushed`, pushed.out.slice(-300));
      repos.push({ name: r.name, path, github: full });
    }
    const project: Project = { slug: action.slug, name: action.name, repos };
    this.d.projects.upsert(project);
    return project;
  }

  /** A read-only checkout pinned to a commit, with the CI state of that commit as evidence. */
  async fetchReference(action: Action<"fetch_reference">): Promise<string> {
    const sha = await this.d.references.resolve(action.github, action.ref);
    const dir = await this.d.references.checkout(action.github, sha);
    const ci = await this.d.prey.referenceStatus(action.github, sha);
    const ciLine =
      ci === "success"
        ? "CI is green at this commit."
        : ci === "failure"
          ? "CI FAILED at this commit: do not use it as a reference without telling the user."
          : ci === "pending"
            ? "CI is still running at this commit."
            : "No CI result for this commit: tell the user it is unverified.";
    return `Reference ready: ${action.github}@${sha} (read-only) at ${dir}. ${ciLine}`;
  }

  /** General lessons become a card in the prey repository; prey cards always need the user's approval. */
  async proposeToPrey(project: Project, card: Card, lessons: Lesson[]): Promise<string | null> {
    if (lessons.length === 0) return null;
    const prey = this.d.projects.list().find((p) => p.slug === PREY_SLUG);
    if (!prey) return null;
    const existing = await this.d.backend.listCards(prey);
    const next = Math.max(0, ...existing.map((c) => Number(/^CAT-(\d+)$/.exec(c.id)?.[1] ?? 0))) + 1;
    const proposal: Card = {
      id: `CAT-${next}`,
      title: `Lessons from ${project.slug} ${card.id}`,
      project: PREY_SLUG,
      repo: prey.repos[0]?.name ?? PREY_SLUG,
      type: "docs",
      risk: "high",
      status: "ready",
      version: "next",
      priorityCritical: false,
      skills: [],
      dependsOn: [],
      consumes: [],
      produces: [],
      references: [],
      // `pnpm sync` regenerates the plugin marketplace, so the proposal must be able to commit it.
      writeScope: ["guidelines/**", "stacks.yaml", ".claude-plugin/**"],
      tokenBudget: this.d.settings.get().cards.defaultTokenBudget,
      acceptance: [
        ...lessons.map(
          (l) =>
            `A guideline covers: "${l.text}" (applies to: ${l.applies.join(", ") || "all"}), as a new item or a new version of an existing one`,
        ),
        "Each changed item has its version bumped in its `item.yaml`",
        "`pnpm sync` was run and `pnpm check` passes",
      ],
      createdAt: this.d.now().toISOString(),
    };
    await this.d.backend.createCard(prey, proposal);
    this.d.notify(
      "card.finished",
      "Prey proposal",
      `${lessons.length} general lesson(s) from ${card.id} became ${proposal.id} in the prey`,
      `/p/${PREY_SLUG}/board`,
    );
    return proposal.id;
  }
}
