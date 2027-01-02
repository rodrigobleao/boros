import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { canWork } from "@boros/application";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { doctor } from "../../commands/doctor.ts";
import { EXIT_OK } from "../../constants.ts";
import {
  ADVICE_FOR_POLICY,
  judges,
  makeSettingsBench,
  NO_FILE_OF_ANY_TRUNK,
  warningOfPolicy,
} from "../../testing/settings-bench.ts";
import { SettingsCheckup } from "../doctor-settings.ts";

const IN_PROJECT_FILE =
  'Correct the path in the project file, or take it out. If the file is still to come, write it as `{ "path": <the path>, "toCome": true }`, and it is not told.';

let bench: ReturnType<typeof makeSettingsBench>;
beforeEach(() => {
  bench = makeSettingsBench();
});
afterEach(() => bench.remove());

describe("the settings that match no file of the trunk, as the doctor tells them", () => {
  it("say where a file is that moved, and one that moved twice", async () => {
    const shop = await bench.projectWith("shop", [
      ["README.md", "checks/judge.ts", "gates/rule.ts"],
      ["README.md", "halfway/judge.ts", "verify/rule.ts"],
      ["README.md", "verify/judge.ts", "verify/rule.ts"],
    ]);
    expect(await bench.look([shop], judges("checks/**", "gates/rule.ts"))).toEqual([
      warningOfPolicy(
        `\`risk.judges.paths\` names \`checks/**\`, ${NO_FILE_OF_ANY_TRUNK}; what it matched is now \`verify/judge.ts\` of the project shop.`,
      ),
      warningOfPolicy(
        `\`risk.judges.paths\` names \`gates/rule.ts\`, ${NO_FILE_OF_ANY_TRUNK}; what it matched is now \`verify/rule.ts\` of the project shop.`,
      ),
    ]);
  });

  it("say no place for a file that was removed, one removed after it moved, and a pattern that never matched", async () => {
    const shop = await bench.projectWith("shop", [
      ["README.md", "checks/judge.ts", "gates/rule.ts"],
      ["README.md", "halfway/judge.ts"],
      ["README.md"],
    ]);
    const policy = { risk: { rules: [{ tier: "T3", paths: ["checks/**", "gates/**", "never/**"] }] } };
    expect(await bench.look([shop], policy)).toEqual(
      ["checks/**", "gates/**", "never/**"].map((pattern) =>
        warningOfPolicy(`\`risk.rules\`, in entry 1 for T3, names \`${pattern}\`, ${NO_FILE_OF_ANY_TRUNK}.`),
      ),
    );
  });

  it("say the folder that many files share, or the first ones and how many more", async () => {
    const names = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"];
    const shop = await bench.projectWith("shop", [
      [...names.map((name) => `old/${name}`), ...names.map((name) => `past/p${name}`)],
      [...names.map((name) => `new/deep/${name}`), ...names.map((name) => `p${name}`)],
    ]);
    const policy = { isolation: { protectedPaths: ["old", "past/"] } };
    expect(await bench.look([shop], policy)).toEqual([
      warningOfPolicy(
        `\`isolation.protectedPaths\` names \`old\`, ${NO_FILE_OF_ANY_TRUNK}; what it matched is now in \`new/deep/\` of the project shop.`,
      ),
      warningOfPolicy(
        `\`isolation.protectedPaths\` names \`past/\`, ${NO_FILE_OF_ANY_TRUNK}; what it matched is now \`pa.ts\`, \`pb.ts\`, \`pc.ts\` and 2 more of the project shop.`,
      ),
    ]);
  });

  it("are told of a project file with their project, and the trunk of another project does not count", async () => {
    const shop = await bench.projectWith("shop", [["pnpm.lock"], ["web/pnpm.lock"]], {
      generated: ["pnpm.lock"],
    });
    const blog = await bench.projectWith("blog", [["pnpm.lock"]], { generated: ["pnpm.lock"] });
    expect(await bench.look([shop, blog])).toEqual([
      {
        name: "settings",
        project: "shop",
        status: "warn",
        seen: "`generated` names `pnpm.lock`, which matches no file of the trunk; what it matched is now `web/pnpm.lock` of the project shop.",
        advice: IN_PROJECT_FILE,
      },
    ]);
  });

  it("are, for two projects with one policy, the patterns that match in neither, and not one that matches in one", async () => {
    const shop = await bench.projectWith("shop", [["checks/judge.ts"], ["gates/judge.ts"]]);
    const blog = await bench.projectWith("blog", [
      ["checks/rule.ts", "proofs/a.ts"],
      ["rules/rule.ts", "proofs/a.ts"],
    ]);
    expect(await bench.look([shop, blog], judges("gates/**", "checks/**", "proofs/**"))).toEqual([
      warningOfPolicy(
        `\`risk.judges.paths\` names \`checks/**\`, ${NO_FILE_OF_ANY_TRUNK}; what it matched is now \`gates/judge.ts\` of the project shop, and \`rules/rule.ts\` of the project blog.`,
      ),
    ]);
  });

  it("are none with the mark, whether or not it matches, in the policy and in a project file", async () => {
    const marked = (path: string) => ({ path, toCome: true });
    const generated = [marked("gone.lock"), marked("README.md")];
    const shop = await bench.projectWith("shop", [["README.md"]], { generated });
    const policy = {
      ...judges(marked("checks/**"), marked("*.md")),
      isolation: { deniedReadPaths: [marked("keys")] },
    };
    expect(await bench.look([shop], policy)).toEqual([
      {
        name: "settings",
        status: "ok",
        seen: "Each pattern and path of the settings that is about the repository matches a file of the trunk or is marked `toCome`: 5 looked at.",
      },
    ]);
  });

  it("are none in a policy and a project file from before the mark whose settings all match", async () => {
    const paths = ["README.md", "pnpm.lock", "checks/judge.ts", "keys/a.pem"];
    const shop = await bench.projectWith("shop", [paths], { generated: ["pnpm.lock"] });
    const policy = {
      risk: { rules: [{ tier: "T3", paths: ["checks/**"] }], judges: { tests: ["judge.ts"] } },
      isolation: { deniedReadPaths: ["keys", "/gone/keys", "~/gone"] },
    };
    expect(await bench.look([shop], policy)).toMatchObject([
      { status: "ok", seen: expect.stringMatching(/: 4 looked at\.$/) },
    ]);
  });

  it("are absent when neither the policy nor a project file names any, whatever boros denies by itself", async () => {
    const shop = await bench.projectWith("shop", [["README.md"]]);
    expect(await bench.look([shop], { isolation: { readablePaths: ["/opt/tools"] } })).toEqual([
      {
        name: "settings",
        status: "absent",
        seen: "Neither the policy nor a project file names a file of the repository by a pattern or a path of its own.",
      },
    ]);
  });
});

describe("the settings that cannot be judged, as the doctor tells them", () => {
  it("are a warning of the project whose trunk cannot be read, with no path of the machine, and no pattern of the policy is told", async () => {
    const shop = await bench.projectWith("shop", [["README.md"]], { generated: ["gone.lock"] });
    const gone = bench.writeProject("gone", join(bench.folder, "gone.git"));
    const findings = await bench.look([gone, shop], judges("checks/**", "gates/**"));
    expect(findings).toEqual([
      {
        name: "settings",
        project: "gone",
        status: "warn",
        seen: "The files of the trunk could not be read, so no setting of this project, and no pattern of the policy, can be said to match nothing.",
        said: expect.stringContaining("fatal: "),
        advice:
          "See what this look says of the repository of the project, mend that, and look again. A trunk that comes from a remote is there once the first stream started.",
      },
      expect.objectContaining({ project: "shop", advice: IN_PROJECT_FILE }),
    ]);
    expect(JSON.stringify(findings)).not.toContain(bench.folder);
  });

  it("are counted in one warning when a project file cannot be read, and when no project is named", async () => {
    const shop = await bench.projectWith("shop", [["README.md"]]);
    const broken = join(bench.folder, "broken.json");
    writeFileSync(broken, "{");
    const counted = (count: string) => ({
      name: "settings",
      status: "warn",
      seen: `${count} of the policy may match nothing: no project that could be read has a file for it, and not every project could be read.`,
      advice: "Name every project file, and correct the one that this look says is wrong, then look again.",
    });
    expect(await bench.look([shop, broken], judges("checks/**", "README.md"))).toEqual([
      counted("1 pattern"),
    ]);
    expect(await bench.look([], judges("checks/**", "README.md"))).toEqual([counted("2 patterns")]);
    expect(await bench.look([shop, broken], judges("README.md"))).toEqual([]);
  });

  it("are those of the project files alone when the policy cannot be read, and never said to be right", async () => {
    const shop = await bench.projectWith("shop", [["README.md"]], { generated: ["gone.lock"] });
    const blog = await bench.projectWith("blog", [["pnpm.lock"]], { generated: ["pnpm.lock"] });
    const unread = { noSuchKey: true };
    expect(await bench.look([shop, blog], unread)).toMatchObject([{ status: "warn", project: "shop" }]);
    expect(await bench.look([blog], unread)).toEqual([]);
  });
});

describe("boros doctor, with a setting that matches no file", () => {
  it("warns with the setting first and what to do, and ends well", async () => {
    const shop = await bench.projectWith("shop", [["checks/judge.ts"], ["gates/judge.ts"]]);
    const said: string[] = [];
    const asked = { ...bench.filesNamed([shop], judges("checks/**")), json: false, listen: "127.0.0.1:8787" };
    const code = await doctor(asked, (line) => said.push(line), [new SettingsCheckup()]);

    expect(code).toBe(EXIT_OK);
    expect(said.slice(2)).toEqual([
      `WARN   settings                     \`risk.judges.paths\` names \`checks/**\`, ${NO_FILE_OF_ANY_TRUNK}; what it matched is now \`gates/judge.ts\` of the project shop.`,
      `       do: ${ADVICE_FOR_POLICY}`,
      "",
      "3 looked at: 2 ok, 1 warn, 0 wrong, 0 absent. boros has what it needs here.",
    ]);
    expect(canWork(await bench.look([shop], judges("checks/**")))).toBe(true);
  });
});
