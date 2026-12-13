import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { readSpec } from "./reader";
import { numberAfter, type SpecWriting, writeSpec } from "./writer";

const NOW = new Date("2026-12-11T10:00:00Z");

/** A create_spec payload that the reader accepts. */
function payload(): Record<string, unknown> {
  return {
    action: "create_spec",
    name: "photo-albums",
    title: "Photo albums",
    input: "Let people group photos into albums",
    stories: [
      {
        title: "Create an album",
        priority: 1,
        description: "A person groups their photos into a named album.",
        why: "Nothing else works without albums.",
        independentTest: "Create an album and see it listed.",
        scenarios: [
          'Given a signed-in person, When they create an album named "Trip", Then "Trip" is listed',
        ],
      },
      {
        title: "Share an album",
        description: "A person shares an album by link.",
        scenarios: ["Given an album, When it is shared, Then a link is shown"],
      },
    ],
    edgeCases: ["What happens when an album is empty?"],
    requirements: ["System MUST let people create albums"],
    successCriteria: ["An album is created in under a second"],
    plan: {
      summary: "Albums over the existing photo store.",
      technicalContext: "**Language/Version**: TypeScript 5.9",
      structure: "src/\ntests/",
      skills: ["systematic-debugging"],
      references: [{ github: "acme/albums", sha: "0123abc", paths: ["src/albums/"] }],
    },
    phases: [
      {
        kind: "setup",
        purpose: "Project initialization",
        tasks: [{ description: "Add the zip dependency in package.json" }],
      },
      { kind: "foundational", tasks: [{ description: "Create the schema in src/db/schema.sql" }] },
      {
        kind: "story",
        story: 1,
        tasks: [
          { description: "Contract test in tests/contract/albums.test.ts", parallel: true },
          { description: "Create the Album model in src/models/album.ts" },
        ],
      },
      { kind: "story", story: 2, tasks: [{ description: "Add the share link in src/routes/share.ts" }] },
      { kind: "polish", tasks: [{ description: "Documentation updates in docs/" }] },
    ],
    contracts: [{ path: "albums.yaml", content: "openapi: 3.0.0" }],
    dataModel: "- **Album**: name, photos",
  };
}

function written(writing: SpecWriting) {
  if (!writing.ok) throw new Error(JSON.stringify(writing.errors));
  return writing;
}

/** A repository whose specs/ folder holds the given folders. */
function repoWithSpecs(...folders: string[]): string {
  const repo = tempDir("boros-spec-writer-");
  for (const folder of folders) mkdirSync(join(repo, "specs", folder), { recursive: true });
  writeFileSync(join(repo, "README.md"), "# app\n");
  return repo;
}

describe("validation by the spec reader", () => {
  it("returns the reader's errors and no files for a payload the reader rejects", () => {
    const bad = payload();
    // Structurally fine, but the phase names no file: the reader's "names no file path" error.
    bad.phases = [{ kind: "setup", tasks: [{ description: "Configure the linter" }] }];
    const repo = repoWithSpecs();

    const writing = writeSpec(repo, bad, NOW);

    expect(writing).toEqual({
      ok: false,
      errors: [
        {
          file: "specs/001-photo-albums/tasks.md",
          line: expect.any(Number),
          message: expect.stringContaining("names no file path"),
        },
      ],
    });
    expect("files" in writing).toBe(false);
    expect(readdirSync(repo)).toEqual(["README.md"]);
  });

  it("returns the reader's error for a scenario that is not Given/When/Then", () => {
    const bad = payload();
    bad.stories = [
      { title: "Create an album", description: "Albums.", scenarios: ["Albums can be created"] },
    ];
    bad.phases = [{ kind: "story", story: 1, tasks: [{ description: "Model in src/models/album.ts" }] }];

    const writing = writeSpec(repoWithSpecs(), bad, NOW);

    expect(writing.ok).toBe(false);
    expect(writing.ok ? [] : writing.errors).toContainEqual(
      expect.objectContaining({
        file: "specs/001-photo-albums/spec.md",
        message: expect.stringContaining("not Given/When/Then"),
      }),
    );
  });

  it("returns the reader's error for a phase naming a story the spec does not have", () => {
    const bad = payload();
    bad.phases = [{ kind: "story", story: 3, tasks: [{ description: "Export in src/export.ts" }] }];

    const writing = writeSpec(repoWithSpecs(), bad, NOW);

    expect(writing.ok ? [] : writing.errors).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining("User Story 3 is not in spec.md") }),
    );
  });

  it("rejects a payload of the wrong shape, naming the field", () => {
    const bad = payload();
    bad.name = "Photo Albums";

    const writing = writeSpec(repoWithSpecs(), bad, NOW);

    expect(writing).toEqual({
      ok: false,
      errors: [{ file: "create_spec", line: 0, message: expect.stringMatching(/^name: /) }],
    });
  });

  it("writes files the reader turns into one draft per phase", () => {
    const repo = repoWithSpecs();
    const writing = written(writeSpec(repo, payload(), NOW));

    for (const file of writing.files) {
      mkdirSync(join(repo, file.path, ".."), { recursive: true });
      writeFileSync(join(repo, file.path), file.content);
    }
    const reading = readSpec(repo, writing.dir);

    expect(reading.ok).toBe(true);
    expect(reading.ok ? reading.drafts : []).toEqual(writing.drafts);
    expect(writing.drafts.map((d) => [d.phase, d.writeScope])).toEqual([
      ["setup", ["package.json"]],
      ["foundational", ["src/db/schema.sql"]],
      ["US1", ["tests/contract/albums.test.ts", "src/models/album.ts"]],
      ["US2", ["src/routes/share.ts"]],
      ["polish", ["docs/**"]],
    ]);
    expect(writing.drafts[0]?.skills).toEqual(["systematic-debugging"]);
    expect(writing.drafts[0]?.contracts).toEqual(["specs/001-photo-albums/contracts/albums.yaml"]);
  });
});

describe("spec folder", () => {
  it("uses the number the caller gives", () => {
    expect(written(writeSpec(repoWithSpecs("001-login"), payload(), NOW, "009")).dir).toBe(
      "specs/009-photo-albums",
    );
  });

  it("numbers past both the folders and the numbers already taken", () => {
    expect(numberAfter(["001-login", "003-search", "notes"], [5])).toBe("006");
    expect(numberAfter([], [])).toBe("001");
  });

  it("is specs/001-<name> in a repository without specs", () => {
    expect(written(writeSpec(repoWithSpecs(), payload(), NOW)).dir).toBe("specs/001-photo-albums");
  });

  it("takes the number after the highest existing spec folder", () => {
    const repo = repoWithSpecs("001-login", "003-search", "notes");
    writeFileSync(join(repo, "specs", "007-not-a-folder.md"), "x");

    const writing = written(writeSpec(repo, payload(), NOW));

    expect(writing.dir).toBe("specs/004-photo-albums");
    expect(writing.files.map((f) => f.path)).toEqual([
      "specs/004-photo-albums/spec.md",
      "specs/004-photo-albums/plan.md",
      "specs/004-photo-albums/tasks.md",
      "specs/004-photo-albums/data-model.md",
      "specs/004-photo-albums/contracts/albums.yaml",
    ]);
  });
});

describe("spec content", () => {
  it("has no boros-specific fields or wording", () => {
    const writing = written(writeSpec(repoWithSpecs(), payload(), NOW));
    const text = writing.files.map((f) => f.content).join("\n");

    for (const word of [
      "boros",
      "card",
      "fang",
      "heart",
      "head",
      "write scope",
      "writeScope",
      "dependsOn",
      "acceptance criteria",
      "create_spec",
    ])
      expect(text.toLowerCase()).not.toContain(word.toLowerCase());
    expect(text).not.toMatch(/```boros/);
  });

  it("follows the Spec Kit templates' headings", () => {
    const writing = written(writeSpec(repoWithSpecs(), payload(), NOW));
    const file = (name: string): string =>
      writing.files.find((f) => f.path.endsWith(`/${name}`))?.content ?? "";

    expect(file("spec.md")).toContain("# Feature Specification: Photo albums");
    expect(file("spec.md")).toContain("**Created**: 2026-12-11");
    expect(file("spec.md")).toContain("### User Story 2 - Share an album (Priority: P2)");
    expect(file("plan.md")).toContain("# Implementation Plan: Photo albums");
    expect(file("tasks.md")).toContain("## Phase 3: User Story 1 - Create an album (Priority: P1)");
    expect(file("tasks.md")).toContain("- [ ] T003 [P] [US1] Contract test in tests/contract/albums.test.ts");
  });
});
