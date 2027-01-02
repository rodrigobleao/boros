import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { acquireInstanceLock } from "../../installation/instance-lock.ts";
import {
  DataFolderCheckup,
  LEAST_NODE_MAJOR,
  LockCheckup,
  NodeCheckup,
  OWN_FILES,
  OwnFilesCheckup,
  thisNode,
} from "../doctor-machine.ts";

const root = mkdtempSync(join(tmpdir(), "boros-doctor-machine-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

const REPOSITORY = join(import.meta.dirname, "..", "..", "..", "..", "..");

/** Whoever runs the tests as the administrator may write everywhere, and cannot see a folder refuse. */
const mayBeRefused = process.getuid?.() !== 0;

describe("a look at Node", () => {
  const look = (version: string, runsTypeScript = true) =>
    new NodeCheckup({ version, runsTypeScript }).examine();

  it("asks for the Node that the repository asks for, in its two places", () => {
    expect(readFileSync(join(REPOSITORY, ".nvmrc"), "utf8").trim()).toBe(String(LEAST_NODE_MAJOR));
    const manifest: unknown = JSON.parse(readFileSync(join(REPOSITORY, "package.json"), "utf8"));
    expect(manifest).toMatchObject({ engines: { node: `>=${LEAST_NODE_MAJOR}` } });
  });

  it("names itself, and is ok with the least Node and with a newer one", async () => {
    expect(new NodeCheckup().about).toBe("node");
    for (const version of ["24.0.0", "24.5.0", "25.1.0", "100.0.0"]) {
      expect(await look(version)).toEqual([
        {
          name: "node",
          status: "ok",
          seen: `Node ${version} runs boros and runs TypeScript files as they are; the repository asks for 24 or newer.`,
        },
      ]);
    }
  });

  it("is wrong with an older Node, or with a version it cannot read", async () => {
    for (const version of ["23.11.0", "22.24.1", "9.99.0", "not-a-version"]) {
      expect(await look(version)).toEqual([
        {
          name: "node",
          status: "wrong",
          seen: `Node ${version} runs boros, and the repository asks for 24 or newer.`,
          advice:
            "Install Node 24 or newer, the version that the file .nvmrc of boros names, and start boros with it.",
        },
      ]);
    }
  });

  it("is wrong with a Node that was told not to run TypeScript files", async () => {
    expect(await look("24.5.0", false)).toEqual([
      {
        name: "node",
        status: "wrong",
        seen: "Node 24.5.0 was started in a way that does not run TypeScript files as they are, and boros is started from its TypeScript files.",
        advice:
          "Start boros without the option that turns that off: look for `--no-strip-types` on its command line and in NODE_OPTIONS.",
      },
    ]);
  });

  it("reads the Node that runs it, and whether that one runs TypeScript", async () => {
    expect(thisNode()).toEqual({ version: process.versions.node, runsTypeScript: true });
    vi.spyOn(process.features, "typescript", "get").mockReturnValue(false);
    expect(thisNode().runsTypeScript).toBe(false);
    expect(await new NodeCheckup().examine()).toMatchObject([{ status: "wrong" }]);
  });
});

describe("a look at the files of boros itself", () => {
  it("finds the skills and the entry of a run of this very checkout", async () => {
    const part = new OwnFilesCheckup();
    expect(part.about).toBe("installation");
    expect(await part.examine()).toEqual([
      {
        name: "installation",
        status: "ok",
        seen: "The files that boros reads of itself are there: its skills and the entry of a run.",
      },
    ]);
  });

  it("knows every skill that the folder of skills holds, and where a run enters", () => {
    const skills = readdirSync(join(import.meta.dirname, "..", "..", "..", "skills")).sort();
    const known = Object.values(OWN_FILES).map((path) => basename(path));
    expect(known.filter((name) => name.endsWith(".md")).sort()).toEqual(skills);
    expect(OWN_FILES["the entry of a run"]).toBe(join(import.meta.dirname, "..", "..", "runner-main.ts"));
    expect(Object.keys(OWN_FILES)).toEqual([
      "the skill plan",
      "the skill implement",
      "the skill review",
      "the skill propose",
      "the skill diagnose",
      "the skill interview",
      "the skill issues",
      "the skill week",
      "the skill research",
      "the entry of a run",
    ]);
  });

  it("is wrong when the text of an interview alone is gone", async () => {
    const files = { ...OWN_FILES, "the skill interview": join(root, "interview.md") };
    expect(await new OwnFilesCheckup(files).examine()).toMatchObject([
      { status: "wrong", seen: "boros cannot read files of its own: the skill interview." },
    ]);
  });

  it("is wrong when one is gone, names it in words and says where it was looked for", async () => {
    const here = join(root, "here.md");
    writeFileSync(here, "A skill.\n");
    const files = {
      "the skill plan": here,
      "the skill review": join(root, "gone.md"),
      "the entry": join(root, "no.ts"),
    };
    expect(await new OwnFilesCheckup(files).examine()).toEqual([
      {
        name: "installation",
        status: "wrong",
        seen: "boros cannot read files of its own: the skill review, the entry.",
        said: `${join(root, "gone.md")}\n${join(root, "no.ts")}`,
        advice:
          "Put the checkout of boros back as its repository has it: `git status` in its folder shows what is gone or changed.",
      },
    ]);
  });
});

describe("a look at a file of boros that is there and closed", () => {
  it.runIf(mayBeRefused)("is wrong when the file cannot be read, as when it is gone", async () => {
    const closed = join(root, "closed.md");
    writeFileSync(closed, "A skill.\n", { mode: 0o000 });
    expect(await new OwnFilesCheckup({ "the skill plan": closed }).examine()).toMatchObject([
      { status: "wrong", seen: "boros cannot read files of its own: the skill plan.", said: closed },
    ]);
  });
});

describe("a look at the data folder", () => {
  const look = (dataDir: string) => new DataFolderCheckup(dataDir).examine();
  const made = (name: string, mode?: number) => {
    const folder = join(root, name);
    mkdirSync(folder);
    if (mode !== undefined) chmodSync(folder, mode);
    return folder;
  };
  const ANOTHER = "or name another folder with --data.";

  it("names itself, and is ok with a folder that is there, can be written and is private", async () => {
    const dataDir = made("there", 0o700);
    expect(new DataFolderCheckup(dataDir).about).toBe("data folder");
    expect(await look(dataDir)).toEqual([
      {
        name: "data folder",
        where: dataDir,
        status: "ok",
        seen: "The data folder is there and can be written.",
      },
    ]);
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it("is wrong with a folder that other users of the machine may read, and says how to close it", async () => {
    const dataDir = made("open", 0o755);
    expect(await look(dataDir)).toEqual([
      {
        name: "data folder",
        where: dataDir,
        status: "wrong",
        seen: "The data folder can be read by other users of the machine: it holds the database, the tokens and the logs.",
        advice: "Make it private to the user that runs boros: `chmod 700` on that folder.",
      },
    ]);
  });

  it.each(["740", "720", "710", "704", "702", "701"])(
    "is wrong with a folder of mode %s: one right of the group or of the others is enough",
    async (mode) => {
      expect(await look(made(`open-${mode}`, Number.parseInt(mode, 8)))).toMatchObject([
        { status: "wrong", advice: expect.stringContaining("chmod 700") },
      ]);
    },
  );

  it("says that a folder that is not there and can be made is absent, and does not make it", async () => {
    const dataDir = join(made("above"), "not", "yet", "data");
    expect(await look(dataDir)).toEqual([
      {
        name: "data folder",
        where: dataDir,
        status: "absent",
        seen: "The data folder is not there: submit, run or serve would start a new installation in it, and the other commands refuse it.",
      },
    ]);
    expect(existsSync(join(root, "above", "not"))).toBe(false);
  });

  it.runIf(mayBeRefused)("is wrong when the folder cannot be made, or cannot be written", async () => {
    const closed = made("closed", 0o500);
    const dataDir = join(closed, "deep", "data");
    expect(await look(dataDir)).toEqual([
      {
        name: "data folder",
        where: dataDir,
        status: "wrong",
        seen: "The data folder is not there and cannot be made: the folder above it cannot be written.",
        advice: `Give the user that runs boros the right to write in the folder above it, ${ANOTHER}`,
      },
    ]);
    expect(await look(closed)).toEqual([
      {
        name: "data folder",
        where: closed,
        status: "wrong",
        seen: "The data folder is there and cannot be written.",
        advice: `Give the user that runs boros the right to write in it, ${ANOTHER}`,
      },
    ]);
  });

  it.runIf(mayBeRefused)("is wrong with a folder that may be written and not entered", async () => {
    expect(await look(made("shut", 0o200))).toMatchObject([{ status: "wrong" }]);
    chmodSync(join(root, "shut"), 0o700);
  });

  it("is wrong when what is named is a file", async () => {
    const file = join(root, "a-file");
    writeFileSync(file, "");
    expect(await look(file)).toEqual([
      {
        name: "data folder",
        where: file,
        status: "wrong",
        seen: "What is named as the data folder is a file, not a folder.",
        advice: `Move that file away, ${ANOTHER}`,
      },
    ]);
  });
});

describe("a look at the lock of the data folder", () => {
  it("names itself, and says that nobody works where there is no lock", async () => {
    const part = new LockCheckup(join(root, "nobody"));
    expect(part.about).toBe("lock");
    expect(await part.examine()).toEqual([
      { name: "lock", status: "ok", seen: "No boros is working in the data folder now." },
    ]);
  });

  it("says which process works there, which is not wrong", async () => {
    const dataDir = join(root, "worked");
    mkdirSync(dataDir);
    const lock = await acquireInstanceLock(dataDir);
    try {
      expect(await new LockCheckup(dataDir).examine()).toEqual([
        {
          name: "lock",
          status: "ok",
          seen: `A boros is working in the data folder now: process ${process.pid}.`,
        },
      ]);
    } finally {
      lock.release();
    }
  });

  it("asks about the data folder it was given", async () => {
    const asked: string[] = [];
    const working = async (dataDir: string) => {
      asked.push(dataDir);
      return { pid: 4242, startedAt: "Mon Dec 21 10:00:00 2026" };
    };
    const found = await new LockCheckup("/data/of/boros", working).examine();
    expect(found[0]?.seen).toBe("A boros is working in the data folder now: process 4242.");
    expect(asked).toEqual(["/data/of/boros"]);
  });
});
