import { describe, expect, it } from "vitest";
import {
  type BothRoundsBench,
  planBlogWithRunHeld,
  REMOTE_REFUSES,
  workByHand,
  workUntilRemoteIsAsked,
} from "../testing/both-rounds-by-hand.ts";
import { ROOMY_BYTES } from "../testing/disk.ts";
import { PROJECT_WITH_ENTRY_GATE, READ_BY_A_REVIEWER } from "../testing/entry-gates.ts";
import { directoryOf } from "../testing/projects.ts";
import { statusOf, stream, tell } from "../testing/requests.ts";
import { BLOG, endStopOfQueue, ofBlog, stopQueue } from "../testing/stopped-queues.ts";

const ONE_PLACE = { ...READ_BY_A_REVIEWER, maxConcurrentStreams: 1 };
const WITH_FLOOR = { ...READ_BY_A_REVIEWER, disk: { floorGigabytes: 1 } };
const BESIDE_BLOG = { policy: ONE_PLACE, projects: directoryOf(PROJECT_WITH_ENTRY_GATE, BLOG) };

const timesAsked = ({ remote, lastGates }: BothRoundsBench) => ({
  remote: remote.askedAbout.length,
  lastGates: lastGates.askedAbout.length,
});

describe("a stream that waits for the remote and for its unheld gates, with one place", () => {
  it("holds the place while its unheld gates run, and leaves it once only the remote is awaited", async () => {
    const { app, remote, lastGates, lookAgain, working } = await workUntilRemoteIsAsked(BESIDE_BLOG);
    const { leavePlaceOfBlog } = await planBlogWithRunHeld(app);
    await lookAgain();
    expect((await statusOf(app, ofBlog)).status).toBe("ready");

    lastGates.answer(1);
    await lookAgain();
    expect((await statusOf(app, ofBlog)).status).toBe("running");
    expect((await statusOf(app, stream)).status).toBe("reverifying");
    remote.answer(1);
    await lookAgain();
    leavePlaceOfBlog();
    await working;
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("has the remote asked and answering while another holds the place, and its unheld gates run once it is left", async () => {
    const bench = await workUntilRemoteIsAsked(BESIDE_BLOG);
    const { app, remote, lastGates, lookAgain, working } = bench;
    await tell(app, stream, { type: "CancelStream" });
    remote.answer(1, REMOTE_REFUSES);
    const { leavePlaceOfBlog } = await planBlogWithRunHeld(app);
    await lookAgain();
    expect((await statusOf(app, ofBlog)).status).toBe("running");

    await tell(app, stream, { type: "ResumeStream" });
    await lookAgain();
    await lookAgain();
    expect(timesAsked(bench)).toEqual({ remote: 2, lastGates: 1 });
    remote.answer(2);
    await lookAgain();
    expect((await statusOf(app, stream)).status).toBe("proving");
    expect(timesAsked(bench)).toEqual({ remote: 2, lastGates: 1 });

    leavePlaceOfBlog();
    await lastGates.untilAsked(2);
    lastGates.answer(2);
    await working;
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("a stream that waits for the remote and for its unheld gates, on a short disk", () => {
  it("has the remote asked and answering, and its unheld gates run once there is room", async () => {
    const whenBothAreNext = ({ disk }: BothRoundsBench) => {
      disk.free = 0;
    };
    const bench = await workUntilRemoteIsAsked({ policy: WITH_FLOOR, whenBothAreNext });
    const { app, disk, remote, lastGates, working } = bench;
    expect(timesAsked(bench)).toEqual({ remote: 1, lastGates: 0 });
    remote.answer(1);
    await working;
    expect((await statusOf(app, stream)).status).toBe("proving");
    expect(timesAsked(bench)).toEqual({ remote: 1, lastGates: 0 });

    disk.free = ROOMY_BYTES;
    const later = workByHand(app);
    await lastGates.untilAsked(1);
    lastGates.answer(1);
    await later.working;
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("a stream that waits for the remote and for its unheld gates, while the queue of its project is stopped", () => {
  const whenBothAreNext = ({ app }: BothRoundsBench) => stopQueue(app, PROJECT_WITH_ENTRY_GATE);

  it("has the remote asked and answering, takes no place, and its unheld gates run once the stop is over", async () => {
    const bench = await workUntilRemoteIsAsked({ ...BESIDE_BLOG, whenBothAreNext });
    const { app, remote, lastGates, lookAgain, working } = bench;
    expect(timesAsked(bench)).toEqual({ remote: 1, lastGates: 0 });
    const { leavePlaceOfBlog } = await planBlogWithRunHeld(app);
    await lookAgain();
    expect((await statusOf(app, ofBlog)).status).toBe("running");
    expect((await statusOf(app, stream)).status).toBe("reverifying");
    leavePlaceOfBlog();

    await endStopOfQueue(app, PROJECT_WITH_ENTRY_GATE);
    await lookAgain();
    expect(timesAsked(bench)).toEqual({ remote: 1, lastGates: 1 });
    remote.answer(1);
    lastGates.answer(1);
    await working;
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("keeps its place while the unheld gates that were under way when the queue stopped still run", async () => {
    const { app, remote, lastGates, lookAgain, working } = await workUntilRemoteIsAsked(BESIDE_BLOG);
    await stopQueue(app, PROJECT_WITH_ENTRY_GATE);
    const { leavePlaceOfBlog } = await planBlogWithRunHeld(app);
    await lookAgain();
    expect((await statusOf(app, ofBlog)).status).toBe("ready");
    lastGates.answer(1);
    await lookAgain();
    expect((await statusOf(app, ofBlog)).status).toBe("running");
    remote.answer(1);
    await lookAgain();
    leavePlaceOfBlog();
    await working;
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});
