import type { Server } from "node:http";
import { ProjectConfigSchema, type Quotas, runUntilIdle } from "@boros/application";
import {
  directoryOf,
  handClock,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
  tickingClock,
} from "@boros/application/testing";
import type { Instant, Policy } from "@boros/kernel";
import { type AccessFile, mintToken, TokenAccess } from "../access.ts";
import type { Pause } from "../feed.ts";
import { createApi } from "../server.ts";
import { follow, type Line } from "./following.ts";

/**
 * Another project that the same boros works on. It names everything a project may name, with a
 * folder, a program or a secret in each place where one fits, so that a test sees none of them leave.
 */
export const SIBLING_PROJECT = ProjectConfigSchema.parse({
  id: "blog",
  organization: "acme",
  repository: "/repositories/blog.git",
  remote: { url: "https://forge.example/acme/blog.git", credentials: ["/opt/secrets/hand-over"] },
  notices: { url: "https://chat.example/hooks/T0PS3CR3T", secretVariable: "NOTICE_KEY" },
  environment: { CACHE: "/var/cache/acme" },
  issues: { repository: "acme/blog", label: "boros", authors: ["ana-writes"] },
  checks: { repository: "acme/blog" },
  pullRequests: { repository: "acme/blog" },
  improve: {},
});

/** The names of the two tokens of these tests. Both are keys of the same owner, told apart by name. */
const NAMES = ["ana", "aldo"] as const;
export type Person = (typeof NAMES)[number];

export type Served = {
  readonly app: TestApplication;
  readonly url: string;
  readonly tokens: Readonly<Record<Person, string>>;
  /** How many times the API said there was something to do. */
  readonly woken: () => number;
  /** What the API reported as its own failures. */
  readonly failures: unknown[];
  /** Calls the API as a person, or as nobody. */
  call(
    as: Person | undefined,
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<Response>;
  /** Opens the feed at a path as a person, or with the token given, and reads it as it comes. */
  follow(
    as: Person | { readonly token: string },
    path: string,
    headers?: Record<string, string>,
  ): Promise<Line>;
  /** The clock that the API reads to tell whether a token has expired. A test moves it by hand. */
  readonly clock: ReturnType<typeof handClock>;
  whenNextResponseCloses(): Promise<void>;
  /** Makes one more token, that stops working at the instant given, and answers it. */
  mintExpiring(as: Person, expiresAt: Instant): string;
  /** Carries out the work that was asked, as the process of boros would. */
  work(): Promise<void>;
  close(): Promise<void>;
};

export type Setting = {
  /** Where the clock of the application starts, for what depends on how old the work is. */
  readonly startMs?: number;
  readonly policy?: Policy;
  /** The wait of the feeds, when a test holds it. */
  readonly pause?: Pause;
  readonly quotas?: Quotas;
  /** The commit that this boros says it runs. */
  readonly commit?: string;
  /** When the last pass of the work ended, as the entry point would tell it at each request. */
  readonly lastPassEndedAt?: () => Instant | undefined;
  readonly takesOrders?: () => boolean;
};

/** An API over an application in memory, listening on a port of this machine that the system chose. */
export async function serve({
  startMs,
  policy,
  pause,
  quotas,
  commit,
  lastPassEndedAt,
  takesOrders,
}: Setting = {}): Promise<Served> {
  const base = testApplication({
    ...(startMs === undefined ? {} : { clock: tickingClock(startMs) }),
    ...(policy ? { policy } : {}),
    ...(quotas ? { quotas } : {}),
  });
  const app = { ...base, projects: directoryOf(TEST_PROJECT, SIBLING_PROJECT) };
  const minted = { ana: mintToken("ana"), aldo: mintToken("aldo") };
  const file: AccessFile = { tokens: NAMES.map((name) => minted[name].entry) };
  const tokens: Record<Person, string> = { ana: minted.ana.token, aldo: minted.aldo.token };
  const clock = handClock();
  let woken = 0;
  const failures: unknown[] = [];
  const server: Server = createApi({
    app,
    access: new TokenAccess(file, clock),
    version: "0.5.0-test",
    since: app.clock.now(),
    ...(commit === undefined ? {} : { commit }),
    ...(lastPassEndedAt ? { lastPassEndedAt } : {}),
    ...(takesOrders ? { takesOrders } : {}),
    ...(pause ? { pause } : {}),
    onWork: () => {
      woken += 1;
    },
    onFailure: (error) => failures.push(error),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The server has no port.");
  const url = `http://127.0.0.1:${address.port}`;
  return {
    app,
    url,
    tokens,
    woken: () => woken,
    failures,
    clock,
    whenNextResponseCloses: () =>
      new Promise((resolve) => {
        server.once("request", (_request, response) => response.once("close", () => resolve()));
      }),
    mintExpiring: (as, expiresAt) => {
      const { token, entry } = mintToken(`${as}-expiring`, expiresAt);
      file.tokens.push(entry);
      return token;
    },
    call: (as, method, path, body, headers = {}) =>
      fetch(`${url}${path}`, {
        method,
        headers: {
          ...(as ? { authorization: `Bearer ${tokens[as]}` } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...headers,
        },
        ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
      }),
    follow: (as, path, headers = {}) =>
      follow(`${url}${path}`, {
        authorization: `Bearer ${typeof as === "string" ? tokens[as] : as.token}`,
        ...headers,
      }),
    work: async () => {
      await runUntilIdle(app);
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
