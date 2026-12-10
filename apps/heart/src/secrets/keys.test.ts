import { describe, expect, it } from "vitest";
import { KEYCHAIN_SERVICE, MacKeychain, type SecurityRun } from "./keys";

const KEY = "sk-test-0123456789abcdef";

/** A fake `security` tool holding generic passwords in memory, recording every call. */
function fakeSecurity() {
  const items = new Map<string, string>();
  const calls: Array<{ args: string[]; input?: string }> = [];
  const run: SecurityRun = async (args, input) => {
    calls.push({ args, ...(input === undefined ? {} : { input }) });
    if (args[0] === "find-generic-password") {
      const account = args[args.indexOf("-a") + 1] ?? "";
      const value = items.get(account);
      return value === undefined
        ? { exitCode: 44, stdout: "", stderr: "The specified item could not be found in the keychain." }
        : { exitCode: 0, stdout: `${value}\n`, stderr: "" };
    }
    if (args[0] === "-i" && input) {
      const m = /-a (\S+) .* -w "([^"]*)"/.exec(input);
      if (m?.[1] && m[2] !== undefined) items.set(m[1], m[2]);
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    return { exitCode: 1, stdout: "", stderr: "unexpected" };
  };
  return { run, calls, items };
}

describe("the macOS Keychain key store", () => {
  it("stores a key through stdin, never in the command's arguments", async () => {
    const security = fakeSecurity();
    const keychain = new MacKeychain(security.run);
    await keychain.set("remote-a", KEY);
    expect(await keychain.get("remote-a")).toBe(KEY);
    for (const call of security.calls) expect(call.args.join(" ")).not.toContain(KEY);
    expect(security.calls[0]?.input).toContain(`-s ${KEYCHAIN_SERVICE} -a remote-a`);
  });

  it("reads a missing key as null", async () => {
    expect(await new MacKeychain(fakeSecurity().run).get("remote-a")).toBeNull();
  });

  it("refuses a key that could break out of its quotes", async () => {
    const security = fakeSecurity();
    await expect(new MacKeychain(security.run).set("remote-a", 'abcdefgh" -x')).rejects.toThrow(
      /not an API key/,
    );
    expect(security.calls).toEqual([]);
  });

  it("refuses an entry id that is not one", async () => {
    await expect(new MacKeychain(fakeSecurity().run).get("-a x")).rejects.toThrow(/not an AI entry id/);
  });

  it("says when the Keychain did not keep the key", async () => {
    const run: SecurityRun = async (args) =>
      args[0] === "-i" ? { exitCode: 0, stdout: "", stderr: "" } : { exitCode: 44, stdout: "", stderr: "" };
    await expect(new MacKeychain(run).set("remote-a", KEY)).rejects.toThrow(/did not keep/);
  });
});
