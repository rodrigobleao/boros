import type { Server } from "node:http";
import { ProjectConfigSchema, runUntilIdle } from "@boros/application";
import {
  directoryOf,
  handClock,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
  tickingClock,
} from "@boros/application/testing";
import { EVERY_PROJECT, type Grant, type Instant, PrincipalSchema } from "@boros/kernel";
import { type AccessFile, mintToken, TokenAccess } from "../access.ts";
import { createApi } from "../server.ts";

/** A project of another organization, which happens to be served by the same boros. */
export const RIVAL_PROJECT = ProjectConfigSchema.parse({
  id: "site",
  organization: "rival",
  repository: "/repositories/site.git",
});

/** Another project of the same organization as the shop. */
export const SIBLING_PROJECT = ProjectConfigSchema.parse({
  id: "blog",
  organization: "acme",
  repository: "/repositories/blog.git",
});

function principal(id: string, organization: string, grants: Grant[]) {
  return PrincipalSchema.parse({ actor: { kind: "person", id }, organization, grants });
}

const PEOPLE = {
  /** Asks for work in the shop, and nothing more. */
  ana: principal("ana", "acme", [{ project: TEST_PROJECT.id, role: "requester" }]),
  /** Only looks. */
  vera: principal("vera", "acme", [{ project: EVERY_PROJECT, role: "viewer" }]),
  /** Reads the trail of the whole organization. */
  aldo: principal("aldo", "acme", [{ project: EVERY_PROJECT, role: "admin" }]),
  /** Administers the shop alone, which says nothing of the rest of the organization. */
  sara: principal("sara", "acme", [{ project: TEST_PROJECT.id, role: "admin" }]),
  /** The administrator of another organization. */
  rui: principal("rui", "rival", [{ project: EVERY_PROJECT, role: "admin" }]),
};
export type Person = keyof typeof PEOPLE;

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
  /** The clock that the API reads to tell whether a token has expired. A test moves it by hand. */
  readonly clock: ReturnType<typeof handClock>;
  /** Makes one more token for a person, that stops working at the instant given, and answers it. */
  mintExpiring(as: Person, expiresAt: Instant): string;
  /** Carries out the work that was asked, as the process of boros would. */
  work(): Promise<void>;
  close(): Promise<void>;
};

/**
 * An API over an application in memory, listening on a port of this machine that the system chose.
 * `startMs` is where the clock of the application starts, for what depends on how old the work is.
 */
export async function serve(startMs?: number): Promise<Served> {
  const base = testApplication(startMs === undefined ? {} : { clock: tickingClock(startMs) });
  const app = { ...base, projects: directoryOf(TEST_PROJECT, SIBLING_PROJECT, RIVAL_PROJECT) };
  const mint = (name: Person) => mintToken(name, PEOPLE[name]);
  const minted = {
    ana: mint("ana"),
    vera: mint("vera"),
    aldo: mint("aldo"),
    sara: mint("sara"),
    rui: mint("rui"),
  };
  const file: AccessFile = { tokens: Object.values(minted).map(({ entry }) => entry) };
  const tokens: Record<Person, string> = {
    ana: minted.ana.token,
    vera: minted.vera.token,
    aldo: minted.aldo.token,
    sara: minted.sara.token,
    rui: minted.rui.token,
  };
  const clock = handClock();
  let woken = 0;
  const failures: unknown[] = [];
  const server: Server = createApi({
    app,
    access: new TokenAccess(file, clock),
    version: "0.5.0-test",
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
    mintExpiring: (as, expiresAt) => {
      const { token, entry } = mintToken(`${as}-expiring`, PEOPLE[as], expiresAt);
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
    work: () => runUntilIdle(app),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
