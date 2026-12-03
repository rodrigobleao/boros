import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { type Project, ProjectRegistry } from "@boros/shared";
import YAML from "yaml";

/** The project registry lives in the boros-settings repo (projects.yaml). */
export class Projects {
  constructor(private readonly file: string) {}

  list(): Project[] {
    if (!existsSync(this.file)) return [];
    return ProjectRegistry.parse(YAML.parse(readFileSync(this.file, "utf8")) ?? { projects: [] }).projects;
  }

  get(slug: string): Project {
    const p = this.list().find((x) => x.slug === slug);
    if (!p) throw new Error(`unknown project: ${slug}`);
    return p;
  }

  upsert(project: Project): void {
    const projects = this.list().filter((p) => p.slug !== project.slug);
    projects.push(project);
    projects.sort((a, b) => a.slug.localeCompare(b.slug));
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, YAML.stringify(ProjectRegistry.parse({ projects })));
  }
}

export { BOROS_SLUG, CATALOG_SLUG } from "@boros/shared";
