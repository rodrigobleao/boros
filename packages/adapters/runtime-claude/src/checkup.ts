import { query } from "@anthropic-ai/claude-agent-sdk";
import { type Examinable, type Finding, saidBy } from "@boros/application";
import { z } from "zod";
import type { StartSession } from "./claude-runtime.ts";
import { noMessage } from "./quota.ts";

/** The request of a session of Claude Code that says who is signed in. It reaches no model. */
const ACCOUNT_REQUEST = "accountInfo";

/** What Claude Code calls its own way to its models. With any other, the sign-in is kept outside Claude Code. */
const OWN_PROVIDER = "firstParty";

/** What Claude Code says where a key or a token would come from, when there is none. */
const NO_SOURCE = "none";

/**
 * What Claude Code says of who is signed in, down to what tells whether anyone is. The name and the
 * organization of the account are not read: a look says that someone is signed in, never who.
 */
const AccountSchema = z.object({
  subscriptionType: z.string().optional(),
  tokenSource: z.string().optional(),
  apiKeySource: z.string().optional(),
  apiProvider: z.string().optional(),
});
type Account = z.infer<typeof AccountSchema>;

const NAME = "runtime claude";

function named(source: string | undefined): boolean {
  return source !== undefined && source !== NO_SOURCE;
}

/** What an account that Claude Code told of means for a run. */
function findingOf(account: Account): Finding {
  if (account.apiProvider !== undefined && account.apiProvider !== OWN_PROVIDER) {
    return {
      name: NAME,
      status: "ok",
      seen: "Claude Code starts, and reaches its models through another provider: that sign-in is kept outside Claude Code and is not judged here.",
      said: `provider: ${account.apiProvider}`,
    };
  }
  if (account.subscriptionType !== undefined) {
    return {
      name: NAME,
      status: "ok",
      seen: "Claude Code starts, and is signed in to an account with a plan.",
    };
  }
  if (named(account.apiKeySource) || named(account.tokenSource)) {
    return {
      name: NAME,
      status: "ok",
      seen: "Claude Code starts with a key or a token that it was given: whether Anthropic still takes it is known at the first run, since asking would spend.",
      said: `key: ${account.apiKeySource ?? NO_SOURCE}, token: ${account.tokenSource ?? NO_SOURCE}`,
    };
  }
  return {
    name: NAME,
    status: "wrong",
    seen: "Claude Code starts, and nobody is signed in to it: every run would fail.",
    advice:
      "Sign in to Claude Code on this machine, with `claude` and then `/login`, or start boros with ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN set.",
  };
}

/**
 * Claude Code as a run needs it: the program starts, and someone is signed in to it. It is asked the
 * way the quota is read: a session that is sent no message, so no model answers and nothing is
 * spent, is asked who is signed in and ended. The reading of the quota itself cannot tell: it
 * answers the same with nobody signed in as for an account with no limits by plan. The model of a
 * route is not judged: only Anthropic knows which names it takes, and asking would spend.
 */
export class ClaudeCheckup implements Examinable {
  readonly about = NAME;
  private readonly startSession: StartSession;

  constructor(startSession: StartSession = query) {
    this.startSession = startSession;
  }

  async examine(): Promise<Finding[]> {
    try {
      return [findingOf(await this.account())];
    } catch (failure) {
      return [
        {
          name: NAME,
          status: "wrong",
          seen: "Claude Code did not start, or did not say who is signed in.",
          said: saidBy(failure),
          advice:
            "Install the packages of boros again with `pnpm install`, which bring Claude Code, and run the check again.",
        },
      ];
    }
  }

  private async account(): Promise<Account> {
    let finish: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const abort = new AbortController();
    const session = this.startSession({
      prompt: noMessage(done),
      options: {
        settingSources: [],
        persistSession: false,
        tools: [],
        permissionMode: "dontAsk",
        abortController: abort,
      },
    });
    try {
      const request: unknown = Reflect.get(session, ACCOUNT_REQUEST);
      if (typeof request !== "function")
        throw new Error("The Claude Agent SDK no longer says who is signed in.");
      return AccountSchema.parse(await Reflect.apply(request, session, []));
    } finally {
      finish();
      session.close();
      abort.abort();
    }
  }
}
