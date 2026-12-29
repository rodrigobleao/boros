import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { credentialProgram, silentProgram } from "../../testing/credentials.ts";
import { tokenFrom } from "../token.ts";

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
const NO_SECRET = "The credential program of the project answered with no secret for github.com.";

/** How the tests ask: with time to spare, and a machine that holds more than the program may see. */
function asking(more: { timeoutMs?: number } = {}) {
  const machine = { PATH: process.env["PATH"], HOME: "/home/someone", OTHER_SECRET: "kept out" };
  return { timeoutMs: 5_000, machine, ...more };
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
    await expect(tokenFrom(helper.program, asking({ timeoutMs: 200 }))).rejects.toThrow(new Error(FAILED));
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
