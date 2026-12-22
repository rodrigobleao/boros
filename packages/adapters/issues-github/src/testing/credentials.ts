import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** What a credential program of the tests wrote down of the last time it was asked. */
export type Seen = {
  /** The words it was started with, after its own name. */
  readonly words: string[];
  /** What it was asked on its input. */
  readonly question: string;
  /** Where programs are, and the folder of the user, as it was given them. */
  readonly path: string;
  readonly home: string;
  /** The variables it was given, by name. */
  readonly variables: string[];
};

export type CredentialProgram = {
  /** The words that a project names in `remote.credentials`. */
  readonly program: string[];
  /** How many times it was asked for a secret. */
  times(): number;
  seen(): Seen;
};

/** What a shell sets by itself, whatever it was given. */
const OF_THE_SHELL = new Set(["PWD", "SHLVL", "_", "OLDPWD"]);

/**
 * A program that answers as a credential helper does, with a secret that the test chose, and
 * writes down what it was asked and what it saw of the machine. `answer` is what it prints when it
 * is asked for a secret: left out, the lines that a helper prints.
 */
export function credentialProgram(folder: string, secret: string, answer?: string): CredentialProgram {
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "hand-over.sh");
  const at = (name: string) => join(folder, name);
  const lines = [
    "#!/bin/sh",
    `printf '%s\\n' "$@" > '${at("words")}'`,
    // Git says what it wants in the last word, after the words that the project gave.
    "for last; do :; done",
    '[ "$last" = get ] || exit 0',
    `cat > '${at("question")}'`,
    `printf '%s' "$PATH" > '${at("path")}'`,
    `printf '%s' "$HOME" > '${at("home")}'`,
    `env > '${at("variables")}'`,
    `echo asked >> '${at("times")}'`,
    answer ?? `echo username=boros-bot\necho 'password=${secret}'`,
  ];
  writeFileSync(file, `${lines.join("\n")}\n`, { mode: 0o755 });
  const read = (name: string) => (existsSync(at(name)) ? readFileSync(at(name), "utf8") : "");
  return {
    program: [file],
    times: () => read("times").split("\n").filter(Boolean).length,
    seen: () => ({
      words: read("words").split("\n").filter(Boolean),
      question: read("question"),
      path: read("path"),
      home: read("home"),
      variables: read("variables")
        .split("\n")
        .map((line) => line.split("=", 1)[0] ?? "")
        .filter((name) => name !== "" && !OF_THE_SHELL.has(name))
        .sort(),
    }),
  };
}
