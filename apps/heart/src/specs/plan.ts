import { Reference } from "@boros/shared";
import type { Line, Report } from "./markdown";

export interface Plan {
  skills: string[];
  references: Reference[];
}

const HEADING = /^(#{1,6})\s+(.*)$/;
const SKILL = /^[\w.-]+(?::[\w.-]+)?$/;
const REFERENCE = /^([\w.-]+\/[\w.-]+)@([0-9a-f]+)\s*(?::|—|–|\s-\s)\s*(.+)$/;

/**
 * The Spec Kit plan template has no place for them, so a plan.md adds two optional sections, one bullet each:
 * `## Skills` (`- <skill name>`) and `## Reference Implementations` (`- owner/repo@<sha>: path, path`).
 */
export function parsePlan(lines: Line[], report: Report): Plan {
  const plan: Plan = { skills: [], references: [] };
  let section: "skills" | "references" | undefined;

  for (const { number, text } of lines) {
    const heading = HEADING.exec(text);
    if (heading) {
      const title = heading[2]?.trim().toLowerCase();
      if (title === "skills") section = "skills";
      else if (title === "reference implementations") section = "references";
      else section = undefined;
      continue;
    }
    const item = /^-\s+(.*)$/.exec(text)?.[1]?.replaceAll("`", "").trim();
    if (!section || !item || /^(none|n\/a)\.?$/i.test(item)) continue;

    if (section === "skills") {
      if (SKILL.test(item)) plan.skills.push(item);
      else report(number, `"${item}" is not a skill name`);
      continue;
    }
    const [, github, sha, paths] = REFERENCE.exec(item) ?? [];
    const reference = Reference.safeParse({
      github,
      sha,
      paths: paths
        ?.split(",")
        .map((p) => p.trim())
        .filter(Boolean),
    });
    if (reference.success) plan.references.push(reference.data);
    else report(number, `"${item}" is not a reference: expected "owner/repo@<commit sha>: path, path"`);
  }
  return plan;
}
