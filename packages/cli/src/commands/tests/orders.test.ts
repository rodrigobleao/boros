import { runUntilIdle } from "@boros/application";
import {
  oneStep,
  plan,
  statusOf,
  TEST_POLICY,
  TEST_PROJECT,
  tell,
  testApplication,
} from "@boros/application/testing";
import { PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { EXIT_FAILED, EXIT_OK } from "../../constants.ts";
import { sayKeptCommit, sayResult } from "../orders.ts";

function said(result: Parameters<typeof sayResult>[2]): { readonly lines: string[]; readonly code: number } {
  const lines: string[] = [];
  const code = sayResult((line) => lines.push(line), "books", result);
  return { lines, code };
}

describe("what is said of an order to a stream", () => {
  it("ends well when the order was taken, now or before", () => {
    expect(said({ kind: "accepted", events: [] })).toEqual({ lines: ["books  accepted"], code: EXIT_OK });
    expect(said({ kind: "duplicate" })).toEqual({ lines: ["books  duplicate"], code: EXIT_OK });
  });

  it("fails, and says why, when the rules of the stream refused it", () => {
    const rejection = { reason: "another_commit", status: "parked" } as const;
    expect(said({ kind: "rejected", rejection })).toEqual({
      lines: ["books  rejected: another_commit, the stream is parked"],
      code: EXIT_FAILED,
    });
    expect(said({ kind: "refused" })).toEqual({ lines: ["books  refused"], code: EXIT_FAILED });
  });
});

const withReviewer = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: { runtime: "other-family", model: "reader" } },
});
const held = StreamIdSchema.parse("held");
const anotherCommit = {
  kind: "rejected",
  rejection: { reason: "another_commit", status: "parked" },
} as const;

/** An application where one stream is parked on a change above what its request lets in. */
async function holding() {
  const app = testApplication({ policy: withReviewer });
  app.world.onChange = () => ({ paths: [".env.production"], lines: 1 });
  await plan(app, held, oneStep);
  await runUntilIdle(app);
  const state = await statusOf(app, held);
  if (state.status !== "parked" || !("head" in state.at)) throw new Error("The stream was not held.");
  return { app, kept: state.at.head };
}

async function keptSaid(app: Parameters<typeof sayKeptCommit>[1], stream = held): Promise<string[]> {
  const lines: string[] = [];
  await sayKeptCommit((line) => lines.push(line), app, TEST_PROJECT, stream, anotherCommit);
  return lines;
}

describe("what is said of the commit a stream keeps, after it refused another one", () => {
  it("names that commit as history and status show it", async () => {
    const { app, kept } = await holding();
    expect(await keptSaid(app)).toEqual([`the stream keeps commit ${kept.slice(0, 10)}`]);
  });

  it("is nothing for an order that was not refused for another commit", async () => {
    const { app } = await holding();
    const lines: string[] = [];
    const say = (line: string) => lines.push(line);
    await sayKeptCommit(say, app, TEST_PROJECT, held, { kind: "accepted", events: [] });
    await sayKeptCommit(say, app, TEST_PROJECT, held, {
      ...anotherCommit,
      rejection: { reason: "too_late", status: "parked" },
    });
    expect(lines).toEqual([]);
  });

  it("is nothing when the stream moved before it was read again, or keeps no commit, or is not there", async () => {
    // Let in by someone else between the refusal and the reading: the API, or another command line.
    const { app } = await holding();
    expect(await tell(app, held, { type: "AuthorizeStream" })).toMatchObject({ kind: "accepted" });
    expect((await statusOf(app, held)).status).not.toBe("parked");
    expect(await keptSaid(app)).toEqual([]);

    // Cancelled before it had a change: parked, and on no commit.
    const early = StreamIdSchema.parse("early");
    await plan(app, early, oneStep);
    expect(await tell(app, early, { type: "CancelStream" })).toMatchObject({ kind: "accepted" });
    expect(await statusOf(app, early)).toMatchObject({ status: "parked", at: { status: "ready" } });
    expect(await keptSaid(app, early)).toEqual([]);

    expect(await keptSaid(app, StreamIdSchema.parse("nowhere"))).toEqual([]);
  });
});
