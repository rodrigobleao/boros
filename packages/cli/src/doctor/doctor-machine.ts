import { accessSync, constants, existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Examinable, Finding } from "@boros/application";
import { DATA_FOLDER_MODE, nearestAbove } from "../installation/folders.ts";
import { type Holder, workingIn } from "../installation/instance-lock.ts";

/**
 * The oldest Node that this repository asks for, in `.nvmrc` and in the `engines` of its package. A
 * test holds the three to the same number. boros is started from its TypeScript files, which this
 * Node runs as they are, and keeps its work in the database that this Node brings.
 */
export const LEAST_NODE_MAJOR = 24;

/** What a look needs to know of the Node that runs boros. A test says its own. */
export type NodeSeen = {
  /** The version, as `process.versions.node` says it. */
  readonly version: string;
  /** Whether this Node runs TypeScript files as they are, as `process.features.typescript` says it. */
  readonly runsTypeScript: boolean;
};

/** The Node that runs this very process. */
export function thisNode(): NodeSeen {
  return { version: process.versions.node, runsTypeScript: process.features.typescript !== false };
}

/** The Node that runs boros: new enough, and able to run the TypeScript files that boros is started from. */
export class NodeCheckup implements Examinable {
  readonly about = "node";
  private readonly node: NodeSeen;

  constructor(node: NodeSeen = thisNode()) {
    this.node = node;
  }

  async examine(): Promise<Finding[]> {
    const { version, runsTypeScript } = this.node;
    const asked = `the repository asks for ${LEAST_NODE_MAJOR} or newer`;
    // The first number of a version. One that cannot be read is no number, and is not new enough.
    if (!(Number(version.split(".", 1).join("")) >= LEAST_NODE_MAJOR)) {
      return [
        {
          name: this.about,
          status: "wrong",
          seen: `Node ${version} runs boros, and ${asked}.`,
          advice: `Install Node ${LEAST_NODE_MAJOR} or newer, the version that the file .nvmrc of boros names, and start boros with it.`,
        },
      ];
    }
    if (!runsTypeScript) {
      return [
        {
          name: this.about,
          status: "wrong",
          seen: `Node ${version} was started in a way that does not run TypeScript files as they are, and boros is started from its TypeScript files.`,
          advice:
            "Start boros without the option that turns that off: look for `--no-strip-types` on its command line and in NODE_OPTIONS.",
        },
      ];
    }
    const seen = `Node ${version} runs boros and runs TypeScript files as they are; ${asked}.`;
    return [{ name: this.about, status: "ok", seen }];
  }
}

const own = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** The files of boros itself that it reads while it works, by what each is called when it is missing. */
export const OWN_FILES: Readonly<Record<string, string>> = {
  "the skill plan": own("../../skills/plan.md"),
  "the skill implement": own("../../skills/implement.md"),
  "the skill review": own("../../skills/review.md"),
  "the skill propose": own("../../skills/propose.md"),
  "the skill diagnose": own("../../skills/diagnose.md"),
  "the skill interview": own("../../skills/interview.md"),
  "the skill issues": own("../../skills/issues.md"),
  "the skill week": own("../../skills/week.md"),
  "the skill research": own("../../skills/research.md"),
  "the entry of a run": own("../runner-main.ts"),
};

function readable(path: string): boolean {
  try {
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/** The files of boros itself: the skills that tell an agent how to work, and the program of a run. */
export class OwnFilesCheckup implements Examinable {
  readonly about = "installation";
  private readonly files: Readonly<Record<string, string>>;

  constructor(files: Readonly<Record<string, string>> = OWN_FILES) {
    this.files = files;
  }

  async examine(): Promise<Finding[]> {
    const missing = Object.entries(this.files).filter(([, path]) => !readable(path));
    if (missing.length === 0) {
      const seen = "The files that boros reads of itself are there: its skills and the entry of a run.";
      return [{ name: this.about, status: "ok", seen }];
    }
    return [
      {
        name: this.about,
        status: "wrong",
        seen: `boros cannot read files of its own: ${missing.map(([name]) => name).join(", ")}.`,
        said: missing.map(([, path]) => path).join("\n"),
        advice:
          "Put the checkout of boros back as its repository has it: `git status` in its folder shows what is gone or changed.",
      },
    ];
  }
}

/** Whether a path may be written, and entered when it is a folder. */
function writable(path: string): boolean {
  try {
    accessSync(path, constants.W_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The bits of a mode that say who may read, write and enter: the owner, the group and the others. */
const PERMISSION_BITS = 0o777;

const ANOTHER_FOLDER = "or name another folder with --data.";

const DATA_FOLDER_ABSENT =
  "The data folder is not there: submit, run or serve would start a new installation in it, and the other commands refuse it.";

/** The data folder: it is there, can be written and is private, or it is not there and can be made. Nothing is written to find out. */
export class DataFolderCheckup implements Examinable {
  readonly about = "data folder";
  private readonly dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  async examine(): Promise<Finding[]> {
    const about = { name: this.about, where: this.dataDir };
    const wrong = (seen: string, advice: string): Finding[] => [{ ...about, status: "wrong", seen, advice }];
    if (!existsSync(this.dataDir)) {
      if (writable(nearestAbove(this.dataDir))) {
        // Absent, not ok: a folder that is missing is most often the wrong one named, or a volume not mounted.
        return [{ ...about, status: "absent", seen: DATA_FOLDER_ABSENT }];
      }
      return wrong(
        "The data folder is not there and cannot be made: the folder above it cannot be written.",
        `Give the user that runs boros the right to write in the folder above it, ${ANOTHER_FOLDER}`,
      );
    }
    if (!statSync(this.dataDir).isDirectory()) {
      return wrong(
        "What is named as the data folder is a file, not a folder.",
        `Move that file away, ${ANOTHER_FOLDER}`,
      );
    }
    if (!writable(this.dataDir)) {
      return wrong(
        "The data folder is there and cannot be written.",
        `Give the user that runs boros the right to write in it, ${ANOTHER_FOLDER}`,
      );
    }
    if ((statSync(this.dataDir).mode & ~DATA_FOLDER_MODE & PERMISSION_BITS) !== 0) {
      return wrong(
        "The data folder can be read by other users of the machine: it holds the database, the tokens and the logs.",
        "Make it private to the user that runs boros: `chmod 700` on that folder.",
      );
    }
    return [{ ...about, status: "ok", seen: "The data folder is there and can be written." }];
  }
}

/** The lock of the data folder: whether a boros is working there now. One that is, is not wrong. */
export class LockCheckup implements Examinable {
  readonly about = "lock";
  private readonly dataDir: string;
  private readonly working: (dataDir: string) => Promise<Holder | undefined>;

  constructor(dataDir: string, working: (dataDir: string) => Promise<Holder | undefined> = workingIn) {
    this.dataDir = dataDir;
    this.working = working;
  }

  async examine(): Promise<Finding[]> {
    const holder = await this.working(this.dataDir);
    const seen =
      holder === undefined
        ? "No boros is working in the data folder now."
        : `A boros is working in the data folder now: process ${holder.pid}.`;
    return [{ name: this.about, status: "ok", seen }];
  }
}
