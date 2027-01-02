import {
  countWithNoun,
  type Examinable,
  type FilesAndMovesOfTrunk,
  type Finding,
  findSettingsWithoutFiles,
  type Installed,
  MAX_FINDINGS_OF_A_PART,
  MAX_SEEN_CHARS,
  type PartOfTrunkNotRead,
  type ProjectConfig,
  type SettingsHeldToTrunks,
  type SettingWithoutFiles,
  withoutTerminalSequences,
} from "@boros/application";
import { TRUNK_FOR_LOOK } from "@boros/workspace-git";

type PlaceOfSetting = SettingWithoutFiles["setting"];
type PlaceOfFiles = SettingWithoutFiles["now"][number]["files"];

const ABOUT = "settings";

const MAX_PATTERN_SHOWN_CHARS = 160;
const CUT_MARK = "…";

const COUNTS_OF_FILES_TO_NAME = [3, 2, 1] as const;

const NOTHING_WRITTEN =
  "Neither the policy nor a project file names a file of the repository by a pattern or a path of its own.";

const ADVICE_FOR_POLICY =
  "Correct the entry in the policy file, or take it out. If its files are still to come, write it as `{ path: <the pattern>, toCome: true }`, and it is not told.";

const ADVICE_FOR_PROJECT_FILE =
  'Correct the path in the project file, or take it out. If the file is still to come, write it as `{ "path": <the path>, "toCome": true }`, and it is not told.';

const SEEN_OF_PART_NOT_READ = {
  files:
    "The files of the trunk could not be read, so no setting of this project, and no pattern of the policy, can be said to match nothing.",
  history: "The history of the trunk could not be read, so where files moved to in it is not known.",
} as const;

const ADVICE_FOR_PART_NOT_READ =
  "See what this look says of the repository of the project, mend that, and look again. A trunk that comes from a remote is there once the first stream started.";

const ADVICE_FOR_PROJECT_NOT_READ =
  "Name every project file, and correct the one that this look says is wrong, then look again.";

const ADVICE_FOR_LEFT_OUT = "Correct the ones that are told and look again: the others are told then.";

function showPath(path: string): string {
  return `\`${withoutTerminalSequences(path)}\``;
}

function showPattern(pattern: string): string {
  if (pattern.length <= MAX_PATTERN_SHOWN_CHARS) return showPath(pattern);
  return showPath(`${pattern.slice(0, MAX_PATTERN_SHOWN_CHARS)}${CUT_MARK}`);
}

function nameSetting(setting: PlaceOfSetting): string {
  if (setting.kind !== "risk.rules") return `\`${setting.kind}\``;
  return `\`risk.rules\`, in entry ${setting.place} for ${setting.tier},`;
}

function describeFilesOfToday(files: PlaceOfFiles, mostNamed: number): string {
  if (files.kind === "folder") return `in ${showPath(`${files.folder}/`)}`;
  const named = files.named.slice(0, mostNamed).map(showPath).join(", ");
  const more = files.more + Math.max(0, files.named.length - mostNamed);
  return more === 0 ? named : `${named} and ${more} more`;
}

function sayWhereFilesAre({ now }: SettingWithoutFiles, mostNamed: number): string {
  if (now.length === 0) return "";
  const places = now.map(
    ({ project, files }) => `${describeFilesOfToday(files, mostNamed)} of the project ${project}`,
  );
  return `; what it matched is now ${places.join(", and ")}`;
}

function describeSettingWithoutFiles(found: SettingWithoutFiles): string {
  const trunk = found.setting.kind === "generated" ? "the trunk" : "the trunk of any project";
  const matchesNothing = `${nameSetting(found.setting)} names ${showPattern(found.pattern)}, which matches no file of ${trunk}`;
  const sentences = COUNTS_OF_FILES_TO_NAME.map(
    (mostNamed) => `${matchesNothing}${sayWhereFilesAre(found, mostNamed)}.`,
  );
  return (
    sentences.find((sentence) => sentence.length <= MAX_SEEN_CHARS) ??
    `${matchesNothing}; what it matched moved, to places too long to say here.`
  );
}

function warnOfSettingWithoutFiles(found: SettingWithoutFiles): Finding {
  const seen = describeSettingWithoutFiles(found);
  if (found.setting.kind !== "generated")
    return { name: ABOUT, status: "warn", seen, advice: ADVICE_FOR_POLICY };
  const { project } = found.setting;
  return { name: ABOUT, project, status: "warn", seen, advice: ADVICE_FOR_PROJECT_FILE };
}

function warnOfPartNotRead(
  { project, part, why }: PartOfTrunkNotRead,
  projects: readonly ProjectConfig[],
): Finding {
  const said = projects.reduce((told, { repository }) => told.replaceAll(repository, "the repository"), why);
  const seen = SEEN_OF_PART_NOT_READ[part];
  return { name: ABOUT, project, status: "warn", seen, said, advice: ADVICE_FOR_PART_NOT_READ };
}

function warnOfProjectNotRead({ undecided, notRead }: SettingsHeldToTrunks): Finding[] {
  const isToldWithTrunkNotRead = notRead.some(({ part }) => part === "files");
  if (undecided === 0 || isToldWithTrunkNotRead) return [];
  const seen = `${countWithNoun(undecided, "pattern")} of the policy may match nothing: no project that could be read has a file for it, and not every project could be read.`;
  return [{ name: ABOUT, status: "warn", seen, advice: ADVICE_FOR_PROJECT_NOT_READ }];
}

function leaveOutWarningsPastLimit(warnings: readonly Finding[]): Finding[] {
  if (warnings.length <= MAX_FINDINGS_OF_A_PART) return [...warnings];
  const told = warnings.slice(0, MAX_FINDINGS_OF_A_PART - 1);
  const seen = `${warnings.length - told.length} more warnings about settings are not told here.`;
  return [...told, { name: ABOUT, status: "warn", seen, advice: ADVICE_FOR_LEFT_OUT }];
}

function sayNoSettingIsWithoutFiles(written: number): Finding {
  if (written === 0) return { name: ABOUT, status: "absent", seen: NOTHING_WRITTEN };
  const seen = `Each pattern and path of the settings that is about the repository matches a file of the trunk or is marked \`toCome\`: ${written} looked at.`;
  return { name: ABOUT, status: "ok", seen };
}

export class SettingsCheckup implements Examinable {
  readonly about = ABOUT;
  private readonly workspaces: FilesAndMovesOfTrunk;

  constructor(workspaces: FilesAndMovesOfTrunk = TRUNK_FOR_LOOK) {
    this.workspaces = workspaces;
  }

  async examine(installed: Installed): Promise<Finding[]> {
    const held = await findSettingsWithoutFiles({ workspaces: this.workspaces }, installed);
    const warnings = [
      ...held.notRead.map((part) => warnOfPartNotRead(part, installed.projects)),
      ...warnOfProjectNotRead(held),
      ...held.withoutFiles.map(warnOfSettingWithoutFiles),
    ];
    if (warnings.length > 0) return leaveOutWarningsPastLimit(warnings);
    const isEveryFileRead = installed.policy !== undefined && !installed.hasProjectNotRead;
    return isEveryFileRead ? [sayNoSettingIsWithoutFiles(held.written)] : [];
  }
}
