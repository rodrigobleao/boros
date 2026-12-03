import { BOROS_SLUG, CATALOG_SLUG, type Project } from "@boros/shared";
import type { CatalogService } from "../catalog/service";
import { describeRepo, loadStackRules } from "./stack";

/** What a head is told about its project: repositories, detected stack, and the catalog items that fit. */
export function projectContext(project: Project, catalog: CatalogService, referencesDir: string): string {
  const rules = loadStackRules(catalog.dir);
  const repos = project.repos.map((r) => ({ ...r, ...describeRepo(r.path, rules) }));
  const repoLines = repos.map(
    (r) =>
      `- ${r.name} → ${r.github} at ${r.path} (commit ${r.head ?? "unknown"})\n  stack: ${r.stack.join(", ") || "unknown"} · agent files: ${r.files.join(", ") || "none"}`,
  );
  const catalogLines = catalog.view(project).map((v) => {
    const e = v.evidence;
    const used =
      e.cards > 0 ? ` · used in ${e.projects} project(s), ${e.firstPass}/${e.cards} cards first-pass` : "";
    const state = v.adopted
      ? ` · adopted ${v.adopted}${v.updateAvailable ? " · UPDATE AVAILABLE" : ""}`
      : ` · ask: "${v.item.question}"`;
    return `- ${v.item.name} (${v.item.kind} ${v.item.version}) — ${v.item.description}${state}${used}`;
  });
  return [
    `Repositories (the first is where this chat runs; the others are readable):\n${repoLines.join("\n")}`,
    `BOROS catalog (${catalog.dir}, project "${CATALOG_SLUG}") — items that fit this project:\n${catalogLines.join("\n") || "(none)"}`,
    `Reference checkouts (fetch_reference) appear under ${referencesDir}.`,
    project.slug === BOROS_SLUG ? "This is BOROS itself." : "",
    project.slug === CATALOG_SLUG ? "This is the BOROS catalog: every card here is high risk." : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
