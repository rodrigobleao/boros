import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Application, ProjectConfigSchema, type RunRequest } from "@boros/application";
import { credentialProgram } from "@boros/issues-github/testing";
import { StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { overview, RequestSchema, submit, work } from "./commands.ts";
import { compose } from "./compose.ts";
import { installTestProject, type TestInstallation } from "./testing/installation.ts";

/**
 * What the adapters do once they are put together, for what only shows there: the map of a project
 * is made by one adapter from what another one reads in git. These tests run real git, a real
 * database and real commands. Each one may take a few seconds.
 */

let installed: TestInstallation;
beforeEach(async () => {
  installed = await installTestProject();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  installed.remove();
});

/** What the scripted runtime plans: an intent that is already a plan, of one step that writes a file. */
const intent = JSON.stringify({
  steps: [
    {
      title: "Add the book model",
      instructions: JSON.stringify({ actions: [{ kind: "write", path: "model.txt", content: "a book\n" }] }),
    },
  ],
  assumptions: [],
});

/** The same application, which also keeps what its runtime was asked. */
function watched(app: Application): { app: Application; requests: RunRequest[] } {
  const requests: RunRequest[] = [];
  const runtime = {
    resume: app.runtime.resume.bind(app.runtime),
    start: (request: RunRequest) => {
      requests.push(request);
      return app.runtime.start(request);
    },
  };
  return { app: { ...app, runtime }, requests };
}

/** Has boros plan and deliver one request of the project, and answers what its runtime was asked. */
async function delivered(project: TestInstallation["project"]): Promise<RunRequest[]> {
  const real = compose({ ...installed, project });
  const { app, requests } = watched(real);
  try {
    await submit(app, project, RequestSchema.parse({ stream: "books", intent }));
    await work(app, installed.dataDir);
    expect(await overview(app)).toEqual([expect.stringMatching(/^books {2}merged at /)]);
    return requests;
  } finally {
    await real.store.close();
  }
}

const MAP = [
  "A map of the project, made by a program from the files of this folder at this moment, so nothing in it is out of date. Start from it instead of listing the folder:",
  "Map of the project. Modules: 1. Files: 3. Lines: 7. A module is a package or a top folder. Each tracked file is listed with its number of lines, and with the names it exports when it is TypeScript or JavaScript.",
  "./ (files: 3, lines: 7)",
  "  README.md 1",
  "  check.mjs 5",
  "  prices.txt 1",
].join("\n");

describe("a project that asks for the map that boros makes, with real git", () => {
  it("has its planner told what git tracks in the workspace, and nobody else", async () => {
    const project = ProjectConfigSchema.parse({ ...installed.project, codeMap: "builtin" });
    const [planning, ...others] = await delivered(project);

    expect(planning?.purpose).toBe("plan");
    expect(planning?.workspace.path).toBe(join(installed.dataDir, "workspaces", "books"));
    expect(planning?.brief.opening).toContain(`\n\n${MAP}\n\n`);
    expect(others.map((request) => request.purpose)).toEqual(["implement"]);
    for (const request of others) expect(request.brief.opening).not.toContain("A map of the project");
  });

  it("says on the error output why a map could not be made, once, and its planner goes without one", async () => {
    const written: unknown[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      written.push(chunk);
      return true;
    });
    const project = ProjectConfigSchema.parse({ ...installed.project, codeMap: "builtin" });
    const real = compose({ ...installed, project });
    // A maker of maps that finds no workspace, as when the folder of the stream is gone.
    const ghost = StreamIdSchema.parse("ghost");
    const codeMap: Application["codeMap"] = {
      describe: (asked) =>
        real.codeMap.describe({ ...asked, workspace: { ...asked.workspace, stream: ghost } }),
    };
    const { app, requests } = watched({ ...real, codeMap });
    try {
      for (const name of ["books", "maps"]) {
        await submit(app, project, RequestSchema.parse({ stream: name, intent }));
        await work(app, installed.dataDir);
      }
      expect(requests.filter((request) => request.purpose === "plan")).toHaveLength(2);
      for (const request of requests) expect(request.brief.opening).not.toContain("A map of the project");
      expect(written).toEqual([
        "boros: the map of the project shop could not be made, and its planner goes without one: The workspace of the stream ghost is missing.\n",
      ]);
    } finally {
      await real.store.close();
    }
  });
});

describe("a project that asks for no map, with real git", () => {
  it("has its planner told nothing of one", async () => {
    const [planning] = await delivered(installed.project);

    expect(planning?.purpose).toBe("plan");
    expect(planning?.brief.opening).not.toContain("map");
  });
});

describe("the quota of the runtimes, once the adapters are put together", () => {
  it("is read from the runtimes of boros, on the clock of the machine: the scripted one has none", async () => {
    const app = compose(installed);
    try {
      expect(await app.quotas.read("scripted")).toBeUndefined();
      expect(await app.quotas.read("no-such-runtime")).toBeUndefined();
    } finally {
      await app.store.close();
    }
  });
});

describe("what the streams leave, once the adapters are put together", () => {
  it("is removed for one stream from the folders of its runs and of its gates, and from no other stream", async () => {
    const app = compose(installed);
    const books = StreamIdSchema.parse("books");
    const left = (stream: string) => [
      join(installed.dataDir, "runs", stream, "run-1"),
      join(installed.dataDir, "evidence", stream, "round-1", "1-check"),
    ];
    for (const folder of [...left("books"), ...left("maps")]) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "output.log"), "what it printed\n");
    }
    try {
      await app.leftovers.remove(books, 30);
      expect(left("books").filter((folder) => existsSync(folder))).toEqual([]);
      expect(left("maps").filter((folder) => existsSync(folder))).toEqual(left("maps"));
      expect(await app.leftovers.statusOf(books)).toEqual({ status: "removed", afterDays: 30 });
    } finally {
      await app.store.close();
    }
  });
});

describe("how to work, as the command line gives it to the application", () => {
  it("has a text of its own for a diagnosis, which asks for a cause that is shown and for no code", async () => {
    const app = compose(installed);
    try {
      expect(app.skills.diagnose).toMatch(/^Find out why this step keeps failing/);
      expect(app.skills.diagnose).toContain("your advice has to stand by itself");
      expect(app.skills.diagnose).toContain("Do not write the code.");
      expect(app.skills.diagnose).toContain("Do not propose to rewrite the request");
      expect(app.skills.diagnose).not.toBe(app.skills.review);
    } finally {
      await app.store.close();
    }
  });
});

describe("the issues of a project, once the adapters are put together", () => {
  it("say an issue that they read wrong on the error output, once, as the other troubles of boros", async () => {
    const written: unknown[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      written.push(chunk);
      return true;
    });
    const issue = {
      number: 7,
      state: "open",
      title: "Sell books",
      user: { login: "ana" },
      labels: [{ name: "boros" }, { name: "autonomy:TI" }],
    };
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify([issue]), { status: 200 }));
    const helper = credentialProgram(join(installed.folder, "credentials"), "a-secret");
    const project = ProjectConfigSchema.parse({
      ...installed.project,
      remote: { url: "https://github.com/acme/shop.git", credentials: helper.program },
      issues: { repository: "acme/shop", label: "boros", authors: ["ana"] },
    });
    const app = compose({ ...installed, project });
    const words =
      "The issue 7 of acme/shop carries the label `autonomy:TI`, which names no tier, and is held at T0: nothing of its change enters the trunk by itself.";
    try {
      await app.inbox.waiting(project);
      await app.inbox.waiting(project);
      expect(written).toEqual([`boros: ${words}\n`]);

      // The same troubles as the rest of boros: what the issues told is known there, and not said again.
      app.troubles.tell("the issues of the project shop", [words]);
      expect(written).toHaveLength(1);
    } finally {
      await app.store.close();
    }
  });
});
