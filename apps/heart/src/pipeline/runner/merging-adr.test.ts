import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp";
import { Git } from "../../git";
import { bringUpToDate } from "./merging";

/** A repository with a decision log: `docs/adr/NNNN-what.md` and a document that links to the ADRs. */
function repo() {
  const dir = tempDir("merging-adr");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString().trim();
  const commit = (files: Record<string, string>, message: string) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    git("add", "-A");
    git("commit", "-qm", message);
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@t");
  commit(
    {
      "docs/adr/0001-first.md": "# 0001. First\n",
      "docs/adr/0002-second.md": "# 0002. Second\n",
      "docs/architecture.md": "# Architecture\n\nDecisions: [0001](adr/0001-first.md).\n",
    },
    "init",
  );
  return { dir, git, commit };
}

/** A card records a decision on its own branch, numbered after the highest on main when it started. */
function card(r: ReturnType<typeof repo>, branch: string, name: string, links: Record<string, string> = {}) {
  r.git("checkout", "-q", "-b", branch, "main");
  r.commit(
    {
      [`docs/adr/0003-${name}.md`]: `# 0003. ${name}\n\nSupersedes [0002](0002-second.md).\n`,
      ...links,
    },
    `docs(${branch}): record ${name}`,
  );
  r.git("checkout", "-q", "main");
}

async function merge(r: ReturnType<typeof repo>, branch: string) {
  r.git("checkout", "-q", branch);
  const up = await bringUpToDate(new Git(r.dir), r.dir, "main", `docs(${branch}): card`);
  r.git("checkout", "-q", "main");
  r.git("merge", "-q", "--squash", branch);
  r.git("commit", "-qm", `docs(${branch}): merged`);
  return up;
}

describe("ADRs numbered at merge (HEART-113)", () => {
  it("gives an ADR whose number main already took the next free one and rewrites the links to it", async () => {
    const r = repo();
    card(r, "ledger", "ledger", {
      "docs/architecture.md":
        "# Architecture\n\nDecisions: [0001](adr/0001-first.md), [0003](adr/0003-ledger.md).\n\nSee ADR 0003.\n",
      "brain/changelog.d/ledger.md": "### Added\n- A ledger (ADR 0003).\n",
    });
    card(r, "routing", "routing");

    expect(await merge(r, "routing")).toEqual({ ok: true, renumbered: [] });
    expect(await merge(r, "ledger")).toEqual({
      ok: true,
      renumbered: [{ from: "docs/adr/0003-ledger.md", to: "docs/adr/0004-ledger.md" }],
    });

    expect(readdirSync(join(r.dir, "docs/adr")).sort()).toEqual([
      "0001-first.md",
      "0002-second.md",
      "0003-routing.md",
      "0004-ledger.md",
    ]);
    expect(readFileSync(join(r.dir, "docs/adr/0004-ledger.md"), "utf8")).toBe(
      "# 0004. ledger\n\nSupersedes [0002](0002-second.md).\n",
    );
    expect(readFileSync(join(r.dir, "docs/architecture.md"), "utf8")).toBe(
      "# Architecture\n\nDecisions: [0001](adr/0001-first.md), [0004](adr/0004-ledger.md).\n\nSee ADR 0004.\n",
    );
    expect(readFileSync(join(r.dir, "brain/changelog.d/ledger.md"), "utf8")).toBe(
      "### Added\n- A ledger (ADR 0004).\n",
    );
    expect(readFileSync(join(r.dir, "docs/adr/0003-routing.md"), "utf8")).toBe(
      "# 0003. routing\n\nSupersedes [0002](0002-second.md).\n",
    );
  });

  it("keeps an ADR whose number is still free on main", async () => {
    const r = repo();
    card(r, "ledger", "ledger");
    const before = r.git("rev-parse", "ledger");
    r.git("checkout", "-q", "ledger");
    expect(await bringUpToDate(new Git(r.dir), r.dir, "main", "unused")).toEqual({
      ok: true,
      renumbered: [],
    });
    expect(r.git("rev-parse", "HEAD")).toBe(before);
  });
});
