import { describe, expect, it } from "vitest";
import { lintRuleIdsOfRepository, lintRuleRegisteredFindings } from "../lint-rules-registered.ts";

const BIOME_CONFIGURATION_JSON = JSON.stringify({
  plugins: ["./lint-rules/no-loose-number.grit", "lint-rules/no-clock-bound.grit"],
  overrides: [{ message: "boros/kernel-purity: the kernel never reads the clock." }],
});

const README = [
  "| Rule | Where | What |",
  "| --- | --- | --- |",
  "| `boros/no-loose-number` | Everywhere | A loose number |",
  "| `boros/no-clock-bound` | Everywhere | A bound of the clock |",
  "| `boros/kernel-purity` | `packages/kernel` | The clock |",
  "| `noFloatingPromises` | Everywhere | A promise nobody waits for |",
].join("\n");

const REPOSITORY_PATHS = [
  "lint-rules/no-loose-number.grit",
  "lint-rules/no-clock-bound.grit",
  "lint-rules/fixtures/no-loose-number.ts",
  "lint-rules/README.md",
];

describe("the lint rules of the repository", () => {
  it("are the rule files of lint-rules and the rules that the messages of Biome start with", () => {
    expect(lintRuleIdsOfRepository(REPOSITORY_PATHS, BIOME_CONFIGURATION_JSON)).toEqual(
      new Set(["boros/no-loose-number", "boros/no-clock-bound", "boros/kernel-purity"]),
    );
  });

  it("hold when each rule file is a plugin, and each rule and message of boros has a row", () => {
    expect(
      lintRuleRegisteredFindings({
        repositoryPaths: REPOSITORY_PATHS,
        biomeConfigurationJson: BIOME_CONFIGURATION_JSON,
        fixtureConfigurationJson: "{}",
        lintRulesReadme: README,
      }),
    ).toEqual([]);
  });

  it("hold when a rule file is kept off, as a plugin of the configuration of the fixtures only", () => {
    expect(
      lintRuleRegisteredFindings({
        repositoryPaths: [...REPOSITORY_PATHS, "lint-rules/no-fixed-wait.grit"],
        biomeConfigurationJson: BIOME_CONFIGURATION_JSON,
        fixtureConfigurationJson: JSON.stringify({ plugins: ["../no-fixed-wait.grit"] }),
        lintRulesReadme: `${README}\n| \`boros/no-fixed-wait\` | Test files, not yet turned on | A wait |`,
      }),
    ).toEqual([]);
  });

  it("hold when a second rule file of one rule is a plugin that holds fewer files, under the row of the rule", () => {
    const repositoryPaths = [...REPOSITORY_PATHS, "lint-rules/no-clock-bound.wider-part.grit"];
    const biomeConfigurationJson = JSON.stringify({
      plugins: [
        "./lint-rules/no-loose-number.grit",
        "./lint-rules/no-clock-bound.grit",
        { path: "./lint-rules/no-clock-bound.wider-part.grit", includes: ["**", "!packages/a.ts"] },
      ],
      overrides: [{ message: "boros/kernel-purity: the kernel never reads the clock." }],
    });

    expect(lintRuleIdsOfRepository(repositoryPaths, biomeConfigurationJson)).toEqual(
      new Set(["boros/no-loose-number", "boros/no-clock-bound", "boros/kernel-purity"]),
    );
    expect(
      lintRuleRegisteredFindings({
        repositoryPaths,
        biomeConfigurationJson,
        fixtureConfigurationJson: "{}",
        lintRulesReadme: README,
      }),
    ).toEqual([]);
  });

  it("refuse a second rule file of one rule that no configuration runs, and a plugin with files that is none", () => {
    const findings = lintRuleRegisteredFindings({
      repositoryPaths: [...REPOSITORY_PATHS, "lint-rules/no-clock-bound.wider-part.grit"],
      biomeConfigurationJson: JSON.stringify({
        plugins: [
          "./lint-rules/no-loose-number.grit",
          "./lint-rules/no-clock-bound.grit",
          { path: "./lint-rules/gone.grit", includes: ["**"] },
        ],
        overrides: [{ message: "boros/kernel-purity: the kernel never reads the clock." }],
      }),
      fixtureConfigurationJson: "{}",
      lintRulesReadme: README,
    });

    expect(findings.map(({ problem }) => problem)).toEqual([
      "lint-rules/no-clock-bound.wider-part.grit is not among its plugins, so Biome never runs it.",
      "It runs the plugin lint-rules/gone.grit, which is not a rule file of lint-rules.",
    ]);
  });

  it("refuse a plugin of the configuration of the fixtures that is not a rule file", () => {
    const findings = lintRuleRegisteredFindings({
      repositoryPaths: REPOSITORY_PATHS,
      biomeConfigurationJson: BIOME_CONFIGURATION_JSON,
      fixtureConfigurationJson: JSON.stringify({ plugins: ["../gone.grit"] }),
      lintRulesReadme: README,
    });

    expect(findings).toEqual([
      {
        rule: "boros/lint-rule-registered",
        where: "lint-rules/fixture-config/biome.json",
        problem: "It runs the plugin lint-rules/gone.grit, which is not a rule file of lint-rules.",
        fix: "Take the plugin out, or write its rule in a .grit file of lint-rules.",
      },
    ]);
  });

  it("refuse a rule file that is not a plugin, and a plugin that is not a rule file", () => {
    const findings = lintRuleRegisteredFindings({
      repositoryPaths: [...REPOSITORY_PATHS, "lint-rules/no-new-thing.grit"],
      biomeConfigurationJson: JSON.stringify({
        plugins: ["./lint-rules/no-loose-number.grit", "./lint-rules/gone.grit"],
      }),
      fixtureConfigurationJson: "{}",
      lintRulesReadme: `${README}\n| \`boros/no-new-thing\` | Everywhere | It |`,
    });

    expect(findings).toEqual([
      {
        rule: "boros/lint-rule-registered",
        where: "biome.json",
        problem: "lint-rules/no-clock-bound.grit is not among its plugins, so Biome never runs it.",
        fix: "Add ./lint-rules/no-clock-bound.grit to the plugins of biome.json, or, to keep it off while the code still breaks it, to those of lint-rules/fixture-config/biome.json.",
      },
      {
        rule: "boros/lint-rule-registered",
        where: "biome.json",
        problem: "lint-rules/no-new-thing.grit is not among its plugins, so Biome never runs it.",
        fix: "Add ./lint-rules/no-new-thing.grit to the plugins of biome.json, or, to keep it off while the code still breaks it, to those of lint-rules/fixture-config/biome.json.",
      },
      {
        rule: "boros/lint-rule-registered",
        where: "biome.json",
        problem: "It runs the plugin lint-rules/gone.grit, which is not a rule file of lint-rules.",
        fix: "Take the plugin out, or write its rule in a .grit file of lint-rules.",
      },
      {
        rule: "boros/lint-rule-registered",
        where: "lint-rules/README.md",
        problem:
          "The table has a row for boros/kernel-purity, which no plugin and no message of biome.json is.",
        fix: "Take the row out, or write the rule.",
      },
    ]);
  });

  it("refuse a rule file and a message of biome.json that have no row in the table", () => {
    const findings = lintRuleRegisteredFindings({
      repositoryPaths: REPOSITORY_PATHS,
      biomeConfigurationJson: BIOME_CONFIGURATION_JSON,
      fixtureConfigurationJson: "{}",
      lintRulesReadme: README.replace("| `boros/no-clock-bound` |", "| no-clock-bound |").replace(
        "| `boros/kernel-purity` |",
        "| kernel-purity |",
      ),
    });

    expect(findings).toEqual([
      {
        rule: "boros/lint-rule-registered",
        where: "lint-rules/README.md",
        problem: "boros/no-clock-bound is a lint rule of this repository, and the table has no row for it.",
        fix: "Add a row for it: the rule, where it applies and what it refuses.",
      },
      {
        rule: "boros/lint-rule-registered",
        where: "lint-rules/README.md",
        problem: "boros/kernel-purity is a lint rule of this repository, and the table has no row for it.",
        fix: "Add a row for it: the rule, where it applies and what it refuses.",
      },
    ]);
  });

  it("read as rule files only the .grit files at the top of lint-rules", () => {
    const findings = lintRuleRegisteredFindings({
      repositoryPaths: [
        "lint-rules/fixtures/one.grit",
        "tools/two.grit",
        "lint-rules/three.grit.md",
        "old/lint-rules/four.grit",
      ],
      biomeConfigurationJson: "{}",
      fixtureConfigurationJson: "{}",
      lintRulesReadme: "",
    });

    expect(findings).toEqual([]);
  });

  it("read a rule of boros only where it starts a message or a row", () => {
    const findings = lintRuleRegisteredFindings({
      repositoryPaths: [],
      biomeConfigurationJson: JSON.stringify({
        includes: ["!@boros/kernel"],
        message: "see boros/kernel-purity: it",
      }),
      fixtureConfigurationJson: "{}",
      lintRulesReadme:
        "Read `boros/kernel-purity` here.\n|`boros/kernel-boundary`| it |\n| A rule | `boros/kernel-gone` |",
    });

    expect(findings).toEqual([]);
  });
});
