import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CATALOG_SLUG, type Card, type EventName, type Project } from "@boros/shared";
import type { CatalogService } from "../catalog/service";
import type { CardsBackend } from "../core/backend";
import { Git } from "../git";
import type { GitHub } from "../github/github";
import type { References } from "../project/references";
import type { Projects } from "../projects";
import type { HeadAction, Lesson } from "../sessions/protocol";
import type { SettingsStore } from "../settings/store";

type Action<K extends HeadAction["action"]> = Extract<HeadAction, { action: K }>;

/**
 * Everything that creates or fetches something outside BOROS: new repositories (hatch), registering existing ones
 * (coil), read-only checkouts of reference implementations (strike, milk), and proposals to the catalog. Not part
 * of orchestration: the heart only calls it when a head asks.
 */
export class Provisioner {
  constructor(
    private readonly d: {
      projects: Projects;
      settings: SettingsStore;
      backend: CardsBackend;
      references: References;
      catalog: CatalogService;
      github?: () => Promise<GitHub>;
      notify: (event: EventName, title: string, body: string, url?: string) => void;
      now: () => Date;
    },
  ) {}

  private root(): string {
    return this.d.settings.get().projects.root.replace(/^~/, process.env.HOME ?? "~");
  }

  /** coil: adopting a repository never changes it; BOROS only remembers where it is. */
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
      await new Git(root).run("clone", `https://github.com/${full}.git`, path);
      const git = new Git(path);
      writeFileSync(join(path, "AGENTS.md"), r.agents ?? `# ${action.name}\n\n${r.description}\n`);
      writeFileSync(join(path, "CLAUDE.md"), "@AGENTS.md\n");
      await git.commitAll("docs: add agent instructions");
      await git.tryRun("push", "origin", "HEAD");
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
    const ci = await this.d.catalog.referenceStatus(action.github, sha);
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

  /** General lessons become a card in the catalog repository; catalog cards always need the user's approval. */
  async proposeToCatalog(project: Project, card: Card, lessons: Lesson[]): Promise<string | null> {
    if (lessons.length === 0) return null;
    const catalog = this.d.projects.list().find((p) => p.slug === CATALOG_SLUG);
    if (!catalog) return null;
    const existing = await this.d.backend.listCards(catalog);
    const next = Math.max(0, ...existing.map((c) => Number(/^CAT-(\d+)$/.exec(c.id)?.[1] ?? 0))) + 1;
    const proposal: Card = {
      id: `CAT-${next}`,
      title: `Lessons from ${project.slug} ${card.id}`,
      project: CATALOG_SLUG,
      repo: catalog.repos[0]?.name ?? CATALOG_SLUG,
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
      writeScope: ["guidelines/**", "stacks.yaml"],
      tokenBudget: this.d.settings.get().cards.defaultTokenBudget,
      acceptance: [
        ...lessons.map(
          (l) =>
            `A guideline covers: "${l.text}" (applies to: ${l.applies.join(", ") || "all"}), as a new item or a new version of an existing one`,
        ),
        "Each changed item has its version bumped, including the boros-catalog metadata in its files",
        "`pnpm sync` was run and `pnpm check` passes",
      ],
      createdAt: this.d.now().toISOString(),
    };
    await this.d.backend.createCard(catalog, proposal);
    this.d.notify(
      "card.finished",
      "Catalog proposal",
      `${lessons.length} general lesson(s) from ${card.id} became ${proposal.id} in the catalog`,
      `/p/${CATALOG_SLUG}/board`,
    );
    return proposal.id;
  }
}
