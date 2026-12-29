import { execFile } from "node:child_process";
import { GITHUB_HOST } from "../constants.ts";

/** What git says to a credential helper to ask for the secret of a host that it reaches over HTTPS. */
const QUESTION = `protocol=https\nhost=${GITHUB_HOST}\n\n`;

/** The word that git puts after the words of a helper when it wants a secret. */
const GET = "get";

/** The line of the answer that holds the secret. */
const PASSWORD_LINE = /^password=(.*)$/m;

/** A secret that can stand in a header as it is: characters that print, with no space among them. */
const USABLE = /^[\x21-\x7e]+$/;

const FAILED =
  "The credential program of the project did not hand over the secret of github.com: it failed, or took too long.";

const NO_SECRET = "The credential program of the project answered with no secret for github.com.";

export type Asking = {
  /** How long the program may take. */
  readonly timeoutMs: number;
  /** The variables of the machine. The program gets two of them: where programs are, and the folder of the user. */
  readonly machine: Readonly<Record<string, string | undefined>>;
};

/**
 * Asks the credential program of a project for the secret of GitHub, the way git asks a credential
 * helper: the words of the program and then `get`, the question on its input, the answer on its
 * output. The secret is answered to the caller and kept nowhere. Nothing that the program printed
 * is repeated, in an error or anywhere else, since it may hold the secret.
 */
export function tokenFrom(program: readonly string[], { timeoutMs, machine }: Asking): Promise<string> {
  const [command = "", ...words] = program;
  const env = { PATH: machine["PATH"] ?? "", HOME: machine["HOME"] ?? "" };
  return new Promise((resolve, reject) => {
    const asked = execFile(command, [...words, GET], { env, timeout: timeoutMs }, (failure, printed) => {
      if (failure) return reject(new Error(FAILED));
      const secret = PASSWORD_LINE.exec(printed)?.[1] ?? "";
      if (!USABLE.test(secret)) return reject(new Error(NO_SECRET));
      resolve(secret);
    });
    // unobservable: quiet: a program that ends before it reads breaks the pipe at a moment that no test can choose
    asked.stdin?.on("error", () => {});
    asked.stdin?.end(QUESTION);
  });
}
