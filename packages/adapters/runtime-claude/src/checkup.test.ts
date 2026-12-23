import { describe, expect, it } from "vitest";
import { ClaudeCheckup } from "./checkup.ts";
import type { StartSession } from "./claude-runtime.ts";

/** A session of Claude Code that says who is signed in, and notes how it was started and ended. */
function sessionThatSays(account: (() => unknown) | undefined) {
  const options: object = {};
  const seen = { sentAMessage: false, inputEnded: false, closed: false, aborted: false, options };
  const startSession: StartSession = ({ prompt, options: given }) => {
    const { abortController, ...rest } = given;
    seen.options = rest;
    abortController?.signal.addEventListener("abort", () => {
      seen.aborted = true;
    });
    void prompt[Symbol.asyncIterator]()
      .next()
      .then((first) => {
        seen.sentAMessage = !first.done;
        seen.inputEnded = first.done === true;
      });
    async function* silent(): AsyncGenerator<unknown> {}
    const methods = {
      interrupt: async () => undefined,
      close: () => {
        seen.closed = true;
      },
    };
    const request = account === undefined ? {} : { accountInfo: async () => account() };
    return Object.assign(silent(), methods, request);
  };
  return { startSession, seen };
}

const look = async (account: (() => unknown) | undefined) => {
  const session = sessionThatSays(account);
  const found = await new ClaudeCheckup(session.startSession).examine();
  // The input of the session is ended a moment after the look, by a promise of its own.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { found, seen: session.seen };
};

const ENDED = { sentAMessage: false, inputEnded: true, closed: true, aborted: true };

describe("a look at Claude Code", () => {
  it("names itself", () => {
    expect(new ClaudeCheckup().about).toBe("runtime claude");
  });

  it("finds an account by its plan or by its address alone, whatever else Claude Code says", async () => {
    const signedIn = [
      {
        name: "runtime claude",
        status: "ok",
        seen: "Claude Code starts, and an account is signed in to it.",
      },
    ];
    expect((await look(() => ({ subscriptionType: "Claude Max", tokenSource: "none" }))).found).toEqual(
      signedIn,
    );
    expect((await look(() => ({ email: "someone@example.test", tokenSource: "none" }))).found).toEqual(
      signedIn,
    );
  });

  it("finds an account that is signed in, says nothing of whose it is, and sends the model nothing", async () => {
    const { found, seen } = await look(() => ({
      email: "someone@example.test",
      organization: "Acme",
      subscriptionType: "Claude Max",
      apiProvider: "firstParty",
    }));

    expect(found).toEqual([
      {
        name: "runtime claude",
        status: "ok",
        seen: "Claude Code starts, and an account is signed in to it.",
      },
    ]);
    expect(JSON.stringify(found)).not.toMatch(/someone|Acme/);
    expect(seen).toEqual({
      ...ENDED,
      options: { settingSources: [], persistSession: false, tools: [], permissionMode: "dontAsk" },
    });
  });

  it("is wrong when nobody is signed in, as Claude Code says it then", async () => {
    const signedOut = {
      name: "runtime claude",
      status: "wrong",
      seen: "Claude Code starts, and nobody is signed in to it: every run would fail.",
      advice:
        "Sign in to Claude Code on this machine, with `claude` and then `/login`, or start boros with ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN set.",
    };
    expect((await look(() => ({ tokenSource: "none", apiProvider: "firstParty" }))).found).toEqual([
      signedOut,
    ]);
    expect((await look(() => ({ tokenSource: "none", apiKeySource: "none" }))).found).toEqual([signedOut]);
    expect((await look(() => ({}))).found).toEqual([signedOut]);
  });

  it("takes a key or a token that Claude Code was given, and says that only a run tells whether it works", async () => {
    const seen =
      "Claude Code starts with a key or a token that it was given: whether Anthropic still takes it is known at the first run, since asking would spend.";
    expect((await look(() => ({ tokenSource: "none", apiKeySource: "ANTHROPIC_API_KEY" }))).found).toEqual([
      { name: "runtime claude", status: "ok", seen, said: "key: ANTHROPIC_API_KEY, token: none" },
    ]);
    expect((await look(() => ({ apiKeySource: "ANTHROPIC_API_KEY" }))).found).toEqual([
      { name: "runtime claude", status: "ok", seen, said: "key: ANTHROPIC_API_KEY, token: none" },
    ]);
    expect((await look(() => ({ tokenSource: "CLAUDE_CODE_OAUTH_TOKEN" }))).found).toEqual([
      { name: "runtime claude", status: "ok", seen, said: "key: none, token: CLAUDE_CODE_OAUTH_TOKEN" },
    ]);
  });

  it("does not judge a sign-in that another provider keeps", async () => {
    expect((await look(() => ({ apiProvider: "bedrock" }))).found).toEqual([
      {
        name: "runtime claude",
        status: "ok",
        seen: "Claude Code starts, and reaches its models through another provider: that sign-in is kept outside Claude Code and is not judged here.",
        said: "provider: bedrock",
      },
    ]);
  });

  it("is wrong when Claude Code does not answer, with what it said, and still ends the session", async () => {
    const { found, seen } = await look(() => {
      throw new Error("spawn claude ENOENT");
    });
    const failed = {
      name: "runtime claude",
      status: "wrong",
      seen: "Claude Code did not start, or did not say who is signed in.",
      advice:
        "Install the packages of boros again with `pnpm install`, which bring Claude Code, and run the check again.",
    };
    expect(found).toEqual([{ ...failed, said: "spawn claude ENOENT" }]);
    expect(seen).toMatchObject(ENDED);

    const gone = await look(undefined);
    expect(gone.found).toEqual([
      { ...failed, said: "The Claude Agent SDK no longer says who is signed in." },
    ]);
    expect(gone.seen).toMatchObject(ENDED);
  });

  it("does not wait for ever for a Claude Code that says nothing, and ends the session", async () => {
    const session = sessionThatSays(() => new Promise(() => {}));
    const found = await new ClaudeCheckup(session.startSession, 30).examine();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(found).toEqual([
      {
        name: "runtime claude",
        status: "wrong",
        seen: "Claude Code did not start, or did not say who is signed in.",
        said: "Claude Code said nothing for as long as a look waits for it.",
        advice:
          "Install the packages of boros again with `pnpm install`, which bring Claude Code, and run the check again.",
      },
    ]);
    expect(session.seen).toMatchObject(ENDED);
  });

  it("is wrong when Claude Code answers something that is no account", async () => {
    const { found } = await look(() => "signed in, trust me");
    expect(found).toMatchObject([
      { status: "wrong", seen: "Claude Code did not start, or did not say who is signed in." },
    ]);
  });
});
