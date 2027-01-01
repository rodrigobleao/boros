import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { credentialProgram, silentProgram } from "../../testing/credentials.ts";
import { SecretNotInTime, tokenFrom } from "../token.ts";

const root = mkdtempSync(join(tmpdir(), "boros-token-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const SECRET_OF_THE_MACHINE = "BOROS_TEST_SECRET_OF_THE_MACHINE";
afterEach(() => {
  delete process.env[SECRET_OF_THE_MACHINE];
});

let cases = 0;
const place = () => join(root, `case-${++cases}`);

const FAILED =
  "The credential program of the project did not hand over the secret of github.com: it failed, or took too long.";
const NOT_IN_TIME =
  "The credential program of the project did not hand over the secret of github.com: it did not answer in time.";
const NO_SECRET = "The credential program of the project answered with no secret for github.com.";

/** How the tests ask: with time to spare, and a machine that holds more than the program may see. */
function asking(more: { timeoutMs?: number } = {}) {
  const machine = { PATH: process.env["PATH"], HOME: "/home/someone", OTHER_SECRET: "kept out" };
  return { timeoutMs: 5_000, machine, ...more };
}

const failureOf = (asked: Promise<string>): Promise<unknown> =>
  asked.then(
    () => "the secret was handed over",
    (failure: unknown) => failure,
  );

function holdThisProcessUntil(isMet: () => boolean): void {
  const cell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  while (!isMet()) Atomics.wait(cell, 0, 0, 5);
}

describe("the secret of GitHub, asked of the credential program of a project", () => {
  it("is the password that the program answers, asked the way git asks a helper", async () => {
    const helper = credentialProgram(place(), "a-secret-of-the-test");
    const secret = await tokenFrom([...helper.program, "of-the-shop"], asking());

    expect(secret).toBe("a-secret-of-the-test");
    expect(helper.seen().words).toEqual(["of-the-shop", "get"]);
    expect(helper.seen().question).toBe("protocol=https\nhost=github.com\n\n");
  });

  it("gives the program where programs are and the folder of the user, and nothing else of the machine", async () => {
    process.env[SECRET_OF_THE_MACHINE] = "kept out";
    const helper = credentialProgram(place(), "a-secret-of-the-test");
    await tokenFrom(helper.program, asking());

    expect(helper.seen().path).toBe(process.env["PATH"]);
    expect(helper.seen().home).toBe("/home/someone");
    expect(helper.seen().variables).toEqual(["HOME", "PATH"]);
  });

  it("is the line of the password among whatever else the program answers", async () => {
    const lines = [
      "capability[]=authtype",
      "username=boros-bot",
      "password=abc.DEF_123",
      "password_expiry_utc=1",
    ];
    const helper = credentialProgram(place(), "unused", lines.map((line) => `echo '${line}'`).join("\n"));
    expect(await tokenFrom(helper.program, asking())).toBe("abc.DEF_123");
  });

  it("is not believed from a program that failed, and nothing that the program printed is repeated", async () => {
    const helper = credentialProgram(place(), "unused", "echo password=printed-before-failing\nexit 3");
    const asked = tokenFrom(helper.program, asking());
    await expect(asked).rejects.toThrow(new Error(FAILED));
  });

  it("is an error when the program cannot be started", async () => {
    await expect(tokenFrom([join(root, "no-such-program")], asking())).rejects.toThrow(new Error(FAILED));
  });

  it("is an error when the program takes longer than it may: nobody is there to answer it", async () => {
    // No clock is read here: the program never answers, so only the limit can end the asking, and
    // an asking that waited for the program would go on until the time limit of this test.
    const helper = silentProgram(place());
    await expect(tokenFrom(helper.program, asking({ timeoutMs: 200 }))).rejects.toThrow(
      new Error(NOT_IN_TIME),
    );
  });

  it.each([
    { how: "goes on", after: (goesOn: string) => goesOn },
    { how: "goes on with its output closed", after: (goesOn: string) => `exec >&- 2>&-\n${goesOn}` },
    { how: "ends with 0 while what it started holds its output", after: (goesOn: string) => `${goesOn} &` },
  ])("did not come in time when the program prints it and then $how", async ({ after }) => {
    const folder = place();
    const goesOn = `while [ -e '${folder}' ]; do sleep 0.1; done`;
    const helper = credentialProgram(folder, "unused", `echo password=printed-before\n${after(goesOn)}`);

    expect(await failureOf(tokenFrom(helper.program, asking({ timeoutMs: 200 })))).toStrictEqual(
      new SecretNotInTime(NOT_IN_TIME),
    );
  });

  it.each([0, 3])(
    "did not come in time when this process was busy past the limit, though the program printed it and ended with %s",
    async (exitCode) => {
      const timeoutMs = 50;
      const ended = place();
      const words = `echo password=a-secret-of-the-test; : > '${ended}'; exit ${exitCode}`;
      const asked = failureOf(tokenFrom(["/bin/sh", "-c", words], asking({ timeoutMs })));
      const askedAtMs = performance.now();
      holdThisProcessUntil(() => existsSync(ended) && performance.now() - askedAtMs > 2 * timeoutMs);

      expect(await asked).toStrictEqual(new SecretNotInTime(NOT_IN_TIME));
    },
  );

  it("is not called late when the program printed more than is held", async () => {
    const answer = "echo password=printed-before-too-much\nhead -c 1100000 /dev/zero";
    const helper = credentialProgram(place(), "unused", answer);
    expect(await failureOf(tokenFrom(helper.program, asking()))).toStrictEqual(new Error(FAILED));
  });

  it.each([
    ["no password", "echo username=boros-bot"],
    ["an empty password", "echo username=boros-bot\necho password="],
    ["a password of two words, which no header carries", "echo 'password=two words'"],
    ["a password with a letter that no header carries", "printf 'password=caf\\303\\251\\n'"],
    ["nothing", "true"],
  ])("is an error when the program answers %s", async (_what, answer) => {
    const helper = credentialProgram(place(), "unused", answer);
    await expect(tokenFrom(helper.program, asking())).rejects.toThrow(new Error(NO_SECRET));
  });
});
