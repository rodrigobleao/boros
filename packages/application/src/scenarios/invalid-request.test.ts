import { InstantSchema, MAX_SUMMARY_CHARS, MS_PER_MINUTE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nextWake, revisitStopped, runUntilIdle } from "../service/run.ts";
import { handClock } from "../testing/clocks.ts";
import { testApplication } from "../testing/fakes.ts";
import {
  ANALYSIS,
  CALLED_INVALID,
  callRequestsInvalid,
  DIAGNOSIS,
  PLANNING,
  REPLANNING,
  REVIEW,
  RUN,
  requestsFor,
  SAID_BY_VENDOR,
} from "../testing/invalid-requests.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../testing/requests.ts";

const REASON = "vendor_refused_request";
const REVISIT_WAIT_MS = 10 * MS_PER_MINUTE;

type Session =
  typeof RUN | typeof PLANNING | typeof REVIEW | typeof DIAGNOSIS | typeof REPLANNING | typeof ANALYSIS;

async function workRefused({ purpose, policy, start }: Session, times: number) {
  const clock = handClock();
  const app = testApplication({ policy, clock });
  callRequestsInvalid(app.world, purpose, times);
  await start(app);
  await runUntilIdle(app);
  const bodies = (await historyOf(app, stream)).map(({ body }) => body);
  return { app, clock, bodies, asked: requestsFor(app.world).filter((each) => each.purpose === purpose) };
}

describe.each([PLANNING, RUN, REVIEW, DIAGNOSIS, REPLANNING, ANALYSIS])(
  "a request that the vendor calls invalid, of the work $work",
  (session) => {
    const { work, purpose, before, after } = session;

    it("is asked again at once in a new session, on the same route and attempt, and the stream goes on", async () => {
      const { app, bodies, asked } = await workRefused(session, 1);

      expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
      expect(bodies.filter(({ type }) => type === "RequestCalledInvalid")).toEqual([
        expect.objectContaining({ work, why: SAID_BY_VENDOR, usage: expect.anything() }),
      ]);
      expect(requestsFor(app.world).map((each) => each.purpose)).toEqual([
        ...before,
        purpose,
        purpose,
        ...after,
      ]);
      const [first, second] = asked;
      expect(second).toMatchObject({ route: first?.route, attempt: first?.attempt });
      expect(second?.run.id).not.toBe(first?.run.id);
      expect(second?.session).toBeUndefined();
    });

    it("stops the stream when it comes twice, for a reason of its own and with the words of the vendor", async () => {
      const { app, bodies } = await workRefused(session, 2);

      const parked = { status: "parked", reason: REASON, detail: SAID_BY_VENDOR };
      expect(await statusOf(app, stream)).toMatchObject(parked);
      expect(bodies.slice(-2)).toMatchObject([
        { type: "RequestCalledInvalid", work },
        { type: "StreamParked", reason: REASON, detail: SAID_BY_VENDOR },
      ]);
      expect(requestsFor(app.world).map((each) => each.purpose)).toEqual([...before, purpose, purpose]);
    });

    it("is asked again with what the stream had left once the stream is taken up, and may come once more", async () => {
      const { app, asked } = await workRefused(session, 3);
      expect(asked).toHaveLength(2);
      await tell(app, stream, { type: "ResumeStream" });
      await runUntilIdle(app);

      expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
      expect(requestsFor(app.world).map((each) => each.purpose)).toEqual([
        ...before,
        ...[purpose, purpose, purpose, purpose],
        ...after,
      ]);
    });
  },
);

describe("a stream whose request the vendor called invalid", () => {
  it("counts what each of its sessions consumed in what it spent", async () => {
    const { app } = await workRefused(RUN, 2);
    const { costMicroUsd } = app.world.usage;
    expect(await statusOf(app, stream)).toMatchObject({ at: { spentMicroUsd: 2 * costMicroUsd } });
  });

  it("goes on in the folder as the last run left it, told that a run was cut short there", async () => {
    const { world, ...app } = testApplication({});
    const NOTES = "src/notes.ts";
    let sessions = 0;
    world.onSession = ({ workspace }) => {
      sessions += 1;
      if (sessions === 1) world.memory.write(workspace.path, NOTES, "half of the work\n");
      return sessions === 1 ? CALLED_INVALID : undefined;
    };
    await plan({ world, ...app }, stream, oneStep);
    await runUntilIdle(app);

    expect(world.opened.slice(0, 2)).toEqual([`prepare ${stream}`, `reopen ${stream}`]);
    expect(world.memory.trunkFile(NOTES)).toBe("half of the work\n");
    const [first, second] = requestsFor(world);
    expect(first?.brief.opening).not.toContain("An earlier run of this step was cut short.");
    expect(second?.brief.opening).toContain("An earlier run of this step was cut short.");
  });

  it("holds nothing: another stream on the same model goes on meanwhile", async () => {
    const app = testApplication({ policy: RUN.policy });
    const other = StreamIdSchema.parse("other");
    callRequestsInvalid(app.world, "implement", 2);
    await plan(app, stream, oneStep);
    await plan(app, other, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: REASON });
    expect(await statusOf(app, other)).toMatchObject({ status: "merged" });
    const routes = [...requestsFor(app.world), ...requestsFor(app.world, other)].map(({ route }) => route);
    expect(new Set(routes.map((route) => JSON.stringify(route)))).toHaveProperty("size", 1);
  });

  it("is taken up again by boros itself once the wait of the policy is over", async () => {
    const { app, clock, bodies } = await workRefused(RUN, 2);
    expect(bodies.at(-1)).toMatchObject({ type: "StreamParked" });
    const stopped = (await historyOf(app, stream)).at(-1)?.meta.occurredAt ?? 0;
    expect(await nextWake(app)).toBe(InstantSchema.parse(stopped + REVISIT_WAIT_MS));

    clock.advance(REVISIT_WAIT_MS);
    await revisitStopped(app);
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "merged" });
  });

  it("is told to its owner in the words of boros, without those of the vendor", async () => {
    const { app } = await workRefused(RUN, 2);
    expect(app.world.notices).toMatchObject([
      { stream, detail: expect.stringContaining("the vendor of its agent refused the request of boros") },
    ]);
    expect(JSON.stringify(app.world.notices)).not.toContain(SAID_BY_VENDOR);
  });

  it("is parked with the words of the vendor cut to the length of a summary", async () => {
    const app = testApplication({ policy: RUN.policy });
    app.world.onSession = () => ({ kind: "invalid_request", why: "w".repeat(MAX_SUMMARY_CHARS + 1) });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const parked = await statusOf(app, stream);
    const detail = "detail" in parked ? parked.detail : undefined;
    expect(detail).toHaveLength(MAX_SUMMARY_CHARS);
    expect((await historyOf(app, stream)).map(({ body }) => body)).toContainEqual(
      expect.objectContaining({ type: "RequestCalledInvalid", why: detail }),
    );
  });
});
