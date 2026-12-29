import { posix } from "node:path";
import { z } from "zod";
import type { Finding } from "../finding.ts";
import { BIOME_CONFIGURATION_PATH } from "./function-size-list.ts";

export const LINT_RULES_README_PATH = "lint-rules/README.md";
export const FIXTURE_CONFIGURATION_PATH = "lint-rules/fixture-config/biome.json";

const FOLDER_OF_THE_FIXTURE_CONFIGURATION = posix.dirname(FIXTURE_CONFIGURATION_PATH);
const FOLDER_OF_THE_ROOT = posix.dirname(BIOME_CONFIGURATION_PATH);

const PLUGIN_FILE = /^lint-rules\/([a-z0-9-]+)(?:\.[a-z0-9-]+)?\.grit$/;
const RULE_THAT_STARTS_A_MESSAGE_OF_BIOME = /"(boros\/[a-z0-9-]+):/g;
const RULE_THAT_STARTS_A_ROW_OF_THE_README = /^\| `(boros\/[a-z0-9-]+)`/gm;
const PREFIX_OF_A_RULE_OF_BOROS = "boros/";

const PluginSchema = z.union([
  z.string(),
  z.object({ path: z.string() }).transform((heldForSomeFiles) => heldForSomeFiles.path),
]);
const BiomePluginsSchema = z.object({ plugins: z.array(PluginSchema).optional() });

export type PlacesOfTheLintRules = Readonly<{
  repositoryPaths: readonly string[];
  biomeConfigurationJson: string;
  fixtureConfigurationJson: string;
  lintRulesReadme: string;
}>;

type PluginsOfEachConfiguration = Readonly<{ turnedOn: readonly string[]; keptOff: readonly string[] }>;

function pluginsOfConfiguration(configurationJson: string, folderOfTheConfiguration: string): string[] {
  return (BiomePluginsSchema.parse(JSON.parse(configurationJson)).plugins ?? []).map((plugin) =>
    posix.normalize(posix.join(folderOfTheConfiguration, plugin)),
  );
}

function unknownPluginFindings(
  plugins: readonly string[],
  pluginFiles: readonly string[],
  where: string,
): Finding[] {
  return plugins
    .filter((plugin) => !pluginFiles.includes(plugin))
    .map((plugin) => ({
      rule: "boros/lint-rule-registered",
      where,
      problem: `It runs the plugin ${plugin}, which is not a rule file of lint-rules.`,
      fix: "Take the plugin out, or write its rule in a .grit file of lint-rules.",
    }));
}

function namesFound(text: string, pattern: RegExp): Set<string> {
  return new Set([...text.matchAll(pattern)].map(([, name = ""]) => name));
}

function pluginFindings(pluginFiles: readonly string[], plugins: PluginsOfEachConfiguration): Finding[] {
  return [
    ...pluginFiles
      .filter((file) => !plugins.turnedOn.includes(file) && !plugins.keptOff.includes(file))
      .map((file) => ({
        rule: "boros/lint-rule-registered",
        where: BIOME_CONFIGURATION_PATH,
        problem: `${file} is not among its plugins, so Biome never runs it.`,
        fix: `Add ./${file} to the plugins of ${BIOME_CONFIGURATION_PATH}, or, to keep it off while the code still breaks it, to those of ${FIXTURE_CONFIGURATION_PATH}.`,
      })),
    ...unknownPluginFindings(plugins.turnedOn, pluginFiles, BIOME_CONFIGURATION_PATH),
    ...unknownPluginFindings(plugins.keptOff, pluginFiles, FIXTURE_CONFIGURATION_PATH),
  ];
}

function readmeFindings(rules: ReadonlySet<string>, rows: ReadonlySet<string>): Finding[] {
  return [
    ...[...rules]
      .filter((rule) => !rows.has(rule))
      .map((rule) => ({
        rule: "boros/lint-rule-registered",
        where: LINT_RULES_README_PATH,
        problem: `${rule} is a lint rule of this repository, and the table has no row for it.`,
        fix: "Add a row for it: the rule, where it applies and what it refuses.",
      })),
    ...[...rows]
      .filter((row) => !rules.has(row))
      .map((row) => ({
        rule: "boros/lint-rule-registered",
        where: LINT_RULES_README_PATH,
        problem: `The table has a row for ${row}, which no plugin and no message of ${BIOME_CONFIGURATION_PATH} is.`,
        fix: "Take the row out, or write the rule.",
      })),
  ];
}

export function lintRuleIdsOfRepository(
  repositoryPaths: readonly string[],
  biomeConfigurationJson: string,
): Set<string> {
  return new Set([
    ...repositoryPaths.flatMap((path) => {
      const ruleOfThePlugin = PLUGIN_FILE.exec(path)?.[1];
      return ruleOfThePlugin === undefined ? [] : [`${PREFIX_OF_A_RULE_OF_BOROS}${ruleOfThePlugin}`];
    }),
    ...namesFound(biomeConfigurationJson, RULE_THAT_STARTS_A_MESSAGE_OF_BIOME),
  ]);
}

export function lintRuleRegisteredFindings(places: PlacesOfTheLintRules): Finding[] {
  const pluginFiles = places.repositoryPaths.filter((path) => PLUGIN_FILE.test(path));
  const plugins = {
    turnedOn: pluginsOfConfiguration(places.biomeConfigurationJson, FOLDER_OF_THE_ROOT),
    keptOff: pluginsOfConfiguration(places.fixtureConfigurationJson, FOLDER_OF_THE_FIXTURE_CONFIGURATION),
  };
  const rules = lintRuleIdsOfRepository(places.repositoryPaths, places.biomeConfigurationJson);
  return [
    ...pluginFindings(pluginFiles, plugins),
    ...readmeFindings(rules, namesFound(places.lintRulesReadme, RULE_THAT_STARTS_A_ROW_OF_THE_README)),
  ];
}
