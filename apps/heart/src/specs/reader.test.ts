import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { type CardDraft, readSpec, type SpecError } from "./reader";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/specs/photo-albums", import.meta.url));
const SPEC = "specs/001-photo-albums";

type SpecFile = "spec.md" | "plan.md" | "tasks.md";

/** A copy of the fixture repository with some text of one spec file replaced. */
function variant(...edits: Array<[SpecFile, string, string]>): string {
  const repo = tempDir("boros-specs-");
  cpSync(FIXTURE, repo, { recursive: true });
  for (const [file, from, to] of edits) {
    const path = join(repo, SPEC, file);
    const text = readFileSync(path, "utf8");
    if (!text.includes(from)) throw new Error(`fixture ${file} has no "${from}"`);
    writeFileSync(path, text.replace(from, to));
  }
  return repo;
}

function drafts(repo = FIXTURE): Map<string, CardDraft> {
  const reading = readSpec(repo, SPEC);
  if (!reading.ok) throw new Error(JSON.stringify(reading.errors));
  return new Map(reading.drafts.map((d) => [d.phase, d]));
}

function errors(repo: string): SpecError[] {
  const reading = readSpec(repo, SPEC);
  return reading.ok ? [] : reading.errors;
}

function lineOf(repo: string, file: SpecFile, text: string): number {
  const lines = readFileSync(join(repo, SPEC, file), "utf8").split("\n");
  return lines.findIndex((l) => l.includes(text)) + 1;
}

describe("phases", () => {
  it("yields one draft per phase, titled from its heading", () => {
    expect([...drafts().values()].map((d) => [d.phase, d.title])).toEqual([
      ["setup", "Setup (Shared Infrastructure)"],
      ["foundational", "Foundational (Blocking Prerequisites)"],
      ["US1", "User Story 1 - Create an album"],
      ["US2", "User Story 2 - Share an album"],
      ["US3", "User Story 3 - Export an album"],
      ["polish", "Polish & Cross-Cutting Concerns"],
    ]);
  });

  it("rejects a phase it does not know", () => {
    const repo = variant(["tasks.md", "Phase 6: Polish & Cross-Cutting Concerns", "Phase 6: Cleanup"]);

    expect(errors(repo)).toContainEqual({
      file: `${SPEC}/tasks.md`,
      line: lineOf(repo, "tasks.md", "Phase 6: Cleanup"),
      message: expect.stringContaining("Cleanup"),
    });
  });

  it("rejects a task outside every phase instead of dropping it", () => {
    const repo = variant(["tasks.md", "## Phase 5: User Story 3", "## User Story 3"]);

    expect(errors(repo)).toContainEqual(
      expect.objectContaining({
        line: lineOf(repo, "tasks.md", "T011"),
        message: expect.stringContaining("outside a phase"),
      }),
    );
  });
});

describe("write scope", () => {
  it("is the set of paths named in the phase's task lines", () => {
    const scopes = Object.fromEntries([...drafts().values()].map((d) => [d.phase, d.writeScope]));

    expect(scopes).toEqual({
      setup: ["package.json", "biome.json"],
      foundational: ["src/db/schema.sql", "src/middleware/auth.ts"],
      US1: ["tests/contract/albums.test.ts", "src/models/album.ts", "src/routes/index.ts"],
      US2: ["app/albums/\\[id\\]/page.tsx", "src/routes/index.ts"],
      US3: ["src/services/export.ts"],
      polish: ["docs/**"],
    });
  });

  it("covers the files of a directory named without a trailing slash", () => {
    const repo = variant([
      "tasks.md",
      "Documentation updates in docs/",
      "Documentation updates in docs/guides",
    ]);

    expect(drafts(repo).get("polish")?.writeScope).toEqual(["docs/guides/**"]);
  });

  it("rejects a phase whose tasks name no path, naming the phase", () => {
    const repo = variant(["tasks.md", " in src/services/export.ts", ""]);

    expect(errors(repo)).toEqual([
      {
        file: `${SPEC}/tasks.md`,
        line: lineOf(repo, "tasks.md", "## Phase 5"),
        message: expect.stringContaining("User Story 3 - Export an album"),
      },
    ]);
  });

  it("rejects a path that leaves the repository", () => {
    const repo = variant(["tasks.md", "in src/services/export.ts", "in ../other/export.ts"]);

    expect(errors(repo)).toContainEqual(
      expect.objectContaining({
        line: lineOf(repo, "tasks.md", "T011"),
        message: expect.stringContaining("../other/export.ts"),
      }),
    );
  });
});

describe("dependencies", () => {
  const dependencies = (repo?: string): Record<string, string[]> =>
    Object.fromEntries([...drafts(repo).values()].map((d) => [d.phase, d.dependsOn]));

  it("follow phase order, and priority between stories that share a file", () => {
    expect(dependencies()).toEqual({
      setup: [],
      foundational: ["setup"],
      US1: ["foundational"],
      US2: ["foundational", "US1"],
      US3: ["foundational"],
      polish: ["US1", "US2", "US3"],
    });
  });

  it("take the priority from spec.md, not the story number", () => {
    const repo = variant(
      ["spec.md", "Create an album (Priority: P1)", "Create an album (Priority: P2)"],
      ["spec.md", "Share an album (Priority: P2)", "Share an album (Priority: P1)"],
    );

    expect(dependencies(repo)).toMatchObject({ US1: ["foundational", "US2"], US2: ["foundational"] });
  });

  it("order a story that writes inside a directory another story owns", () => {
    const repo = variant(["tasks.md", "in src/services/export.ts", "in src/models/"]);

    expect(dependencies(repo).US3).toEqual(["foundational", "US1"]);
  });
});

describe("acceptance", () => {
  it("is the scenarios of the matching user story", () => {
    expect(drafts().get("US1")?.acceptance).toEqual([
      'Given a signed-in person, When they create an album named "Trip", Then "Trip" is listed',
      'Given an album named "Trip", When they create another "Trip", Then it is rejected',
    ]);
  });

  it("is empty for phases without a user story", () => {
    const all = drafts();

    expect(["setup", "foundational", "polish"].map((p) => all.get(p)?.acceptance)).toEqual([[], [], []]);
  });

  it("rejects a story phase without scenarios, naming the story", () => {
    const repo = variant([
      "spec.md",
      "1. **Given** an album, **When** it is shared, **Then** a link is shown",
      "",
    ]);

    expect(errors(repo)).toEqual([
      {
        file: `${SPEC}/spec.md`,
        line: lineOf(repo, "spec.md", "### User Story 2"),
        message: expect.stringContaining("User Story 2"),
      },
    ]);
  });

  it("rejects a scenario that is not Given/When/Then instead of dropping it", () => {
    const repo = variant(["spec.md", "**Then** a link is shown", "a link is shown"]);

    expect(errors(repo)).toContainEqual(
      expect.objectContaining({
        file: `${SPEC}/spec.md`,
        line: lineOf(repo, "spec.md", "it is shared"),
      }),
    );
  });
});

describe("contracts, skills and references", () => {
  it("lists the files under contracts/ on every draft", () => {
    for (const draft of drafts().values()) {
      expect(draft.contracts).toEqual([
        `${SPEC}/contracts/albums.yaml`,
        `${SPEC}/contracts/events/album-shared.md`,
      ]);
    }
  });

  it("has no contracts without a contracts/ folder", () => {
    const repo = variant(["tasks.md", " from contracts/albums.yaml", ""]);
    rmSync(join(repo, SPEC, "contracts"), { recursive: true });

    expect(drafts(repo).get("US1")?.contracts).toEqual([]);
  });

  it("reads skills and references from plan.md", () => {
    const draft = drafts().get("US1");

    expect(draft?.skills).toEqual(["systematic-debugging", "api-design"]);
    expect(draft?.references).toEqual([
      {
        github: "github/spec-kit",
        sha: "be0c8d65066b",
        paths: ["templates/spec-template.md", "templates/tasks-template.md"],
      },
      { github: "acme/albums", sha: "0123abc", paths: ["src/albums/"] },
    ]);
  });

  it("rejects a reference that is not pinned to a commit", () => {
    const repo = variant(["plan.md", "acme/albums@0123abc", "acme/albums@main"]);

    expect(errors(repo)).toEqual([
      {
        file: `${SPEC}/plan.md`,
        line: lineOf(repo, "plan.md", "acme/albums"),
        message: expect.stringContaining("acme/albums@main"),
      },
    ]);
  });
});

describe("malformed input", () => {
  it.each(["spec.md", "plan.md", "tasks.md"] as const)("reports a missing %s", (file) => {
    const repo = variant();
    rmSync(join(repo, SPEC, file));

    expect(errors(repo)).toContainEqual({
      file: `${SPEC}/${file}`,
      line: 1,
      message: expect.stringContaining("missing"),
    });
  });

  it("reports an unknown story marker", () => {
    const repo = variant(["tasks.md", "T011 [US3]", "T011 [US7]"]);

    expect(errors(repo)).toContainEqual({
      file: `${SPEC}/tasks.md`,
      line: lineOf(repo, "tasks.md", "T011"),
      message: expect.stringContaining("US7"),
    });
  });

  it("reports a story phase that spec.md does not have", () => {
    const repo = variant(["tasks.md", "Phase 5: User Story 3", "Phase 5: User Story 8"]);

    expect(errors(repo)).toContainEqual(
      expect.objectContaining({
        line: lineOf(repo, "tasks.md", "## Phase 5"),
        message: expect.stringContaining("User Story 8"),
      }),
    );
  });

  it("reports a duplicate task id", () => {
    const repo = variant(["tasks.md", "T011 [US3]", "T010 [US3]"]);

    expect(errors(repo)).toContainEqual({
      file: `${SPEC}/tasks.md`,
      line: lineOf(repo, "tasks.md", "T010 [US3]"),
      message: expect.stringContaining("T010"),
    });
  });

  it("reports a task line without an id", () => {
    const repo = variant(["tasks.md", "- [ ] T013", "- [ ] TXXX"]);

    expect(errors(repo)).toContainEqual(expect.objectContaining({ line: lineOf(repo, "tasks.md", "TXXX") }));
  });

  it("reports a comment that is never closed", () => {
    const repo = variant(["tasks.md", "## Phase 6", "<!--\n## Phase 6"]);

    expect(errors(repo)).toContainEqual(
      expect.objectContaining({
        line: expect.any(Number),
        message: expect.stringContaining("never closed"),
      }),
    );
  });

  it("returns an error instead of throwing when a file cannot be read", () => {
    const repo = variant();
    rmSync(join(repo, SPEC, "plan.md"));
    mkdirSync(join(repo, SPEC, "plan.md"));

    expect(errors(repo)).toContainEqual(
      expect.objectContaining({ file: `${SPEC}/plan.md`, message: expect.stringContaining("EISDIR") }),
    );
  });
});
