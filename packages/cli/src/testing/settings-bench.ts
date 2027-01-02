import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FindingSchema } from "@boros/application";
import { gitOutput } from "@boros/workspace-git";
import { createRepository } from "@boros/workspace-git/testing";
import { stringify } from "yaml";
import { SettingsCheckup } from "../doctor/doctor-settings.ts";
import { readFiles } from "../installation/doctor-files.ts";

type PathsOfCommit = readonly string[];

const filesAt = (paths: PathsOfCommit) =>
  Object.fromEntries(paths.map((path) => [path, `the file ${path.split("/").at(-1)}\n`]));

async function commitOnTrunk(seed: string, paths: PathsOfCommit): Promise<void> {
  await gitOutput(seed, ["rm", "-r", "--quiet", "."]);
  for (const [path, content] of Object.entries(filesAt(paths))) {
    mkdirSync(dirname(join(seed, path)), { recursive: true });
    writeFileSync(join(seed, path), content);
  }
  await gitOutput(seed, ["add", "--all"]);
  await gitOutput(seed, ["commit", "--quiet", "--message", "Go on"]);
  await gitOutput(seed, ["push", "--quiet", join(dirname(seed), "project.git"), "HEAD:refs/heads/main"]);
}

export function makeSettingsBench() {
  const folder = mkdtempSync(join(tmpdir(), "boros-doctor-settings-"));

  function writeProject(id: string, repository: string, more: object = {}): string {
    const file = join(folder, `${id}.json`);
    writeFileSync(file, JSON.stringify({ id, organization: "acme", repository, ...more }));
    return file;
  }

  async function projectWith(
    id: string,
    [first = ["README.md"], ...later]: readonly PathsOfCommit[],
    more: object = {},
  ): Promise<string> {
    const place = join(folder, id);
    mkdirSync(place);
    const repository = await createRepository(place, filesAt(first));
    for (const paths of later) await commitOnTrunk(join(place, "seed"), paths);
    return writeProject(id, repository, more);
  }

  function filesNamed(projectFiles: readonly string[], policy: object) {
    const policyFile = join(folder, "policy.yaml");
    writeFileSync(policyFile, stringify(policy));
    return { dataDir: join(folder, "data"), projectFiles, policyFile };
  }

  async function look(
    projectFiles: readonly string[],
    policy: object = {},
    part: SettingsCheckup = new SettingsCheckup(),
  ) {
    const findings = await part.examine(readFiles(filesNamed(projectFiles, policy)).installed);
    return findings.map((finding) => FindingSchema.parse(finding));
  }

  const remove = () => rmSync(folder, { recursive: true, force: true });
  return { folder, writeProject, projectWith, filesNamed, look, remove };
}

export const judges = (...paths: unknown[]) => ({ risk: { judges: { paths } } });

export const ADVICE_FOR_POLICY =
  "Correct the entry in the policy file, or take it out. If its files are still to come, write it as `{ path: <the pattern>, toCome: true }`, and it is not told.";

export const NO_FILE_OF_ANY_TRUNK = "which matches no file of the trunk of any project";

export function warningOfPolicy(seen: string) {
  return { name: "settings", status: "warn", seen, advice: ADVICE_FOR_POLICY };
}
