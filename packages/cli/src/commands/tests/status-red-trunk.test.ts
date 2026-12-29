import { keepOpenTroubles, ProjectConfigSchema, subjectThatMayWorkAgain } from "@boros/application";
import {
  books,
  breakTrunk,
  directoryOf,
  endStopOfQueue,
  maps,
  PROJECT_CHECKED_AFTER_EVERY_STEP,
  policyWith,
  prices,
  refusalBy,
  shopWhoseTrunkBreaks,
  stopQueue,
  TEST_PROJECT,
  testApplication,
  workAfter,
  workOnRequests,
} from "@boros/application/testing";
import { MS_PER_MINUTE, MS_PER_SECOND } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { TroublesSaidOnce } from "../../shared/troubles.ts";
import { overview } from "../commands.ts";
import { listLinesOfProjectStatus } from "../status.ts";

const WAITS = "waiting for the trunk, which the check verify refuses by itself";
const REPORTED = "The check verify refused the work: build.txt:1 the build does not start";

const redAt = (trunk: string, waiting: number, reported = REPORTED) =>
  `The trunk of the project shop is red at ${trunk} for the check verify, which has refused it without the change of any stream since 1970-01-01T00:00:01.000Z. Streams that wait for it: ${waiting}. They go on by themselves once it moves or the check passes there, and a request that mends it is judged as usual. The check reported: ${reported}`;

const whereEachIs = (lines: readonly string[]) =>
  lines.map((line) => line.split("  ").slice(0, 2).join("  "));

describe("boros status, of a trunk that a check refuses by itself", () => {
  it("says it on one line right after the counts and a stopped queue, and of each stream that waits that it waits for the trunk, until the trunk is mended", async () => {
    const parts = shopWhoseTrunkBreaks();
    const { world, clock, project } = parts;
    const app = testApplication(parts);
    breakTrunk(world);
    await workOnRequests(app, books, maps, prices);
    const waiting = [`books  ${WAITS}`, `maps  ${WAITS}`, `prices  ${WAITS}`];
    const [counts, red, ...streams] = await listLinesOfProjectStatus(app, project);
    expect([counts, red]).toEqual(["3 under way, 0 merged in the last 24 hours", redAt(world.trunk, 3)]);
    expect(streams).toEqual(await overview(app));
    expect(whereEachIs(streams)).toEqual(waiting);

    await stopQueue(app, project);
    const stopped = await listLinesOfProjectStatus(app, project);
    expect(stopped[1]).toMatch(/^The queue of the project shop has been stopped since /);
    expect(stopped[2]).toBe(red);
    await endStopOfQueue(app, project);

    world.memory.repository.land("build.txt", "works again\n");
    await workAfter({ app, clock }, MS_PER_MINUTE);
    const mended = await listLinesOfProjectStatus(testApplication(parts), project);
    expect(mended.join("\n")).not.toMatch(/is red at|waiting for the trunk/);
    expect(mended[0]).toBe("0 under way, 3 merged in the last 24 hours");
  });

  it("says the same to a process that starts again, before anything was asked, and whichever project is asked about", async () => {
    const parts = shopWhoseTrunkBreaks();
    const { world, checks, project } = parts;
    const blog = ProjectConfigSchema.parse({ ...TEST_PROJECT, id: "blog" });
    breakTrunk(world);
    await workOnRequests(testApplication(parts), books, maps);
    const judged = checks.judged.length;
    const again = { ...testApplication(parts), projects: directoryOf(blog, project) };
    const [counts, ...lines] = await listLinesOfProjectStatus(again, blog);
    expect(counts).toBe("0 under way, 0 merged in the last 24 hours");
    expect(lines[0]).toBe(redAt(world.trunk, 2));
    expect(whereEachIs(lines.slice(1))).toEqual([`books  ${WAITS}`, `maps  ${WAITS}`]);
    expect(checks.judged).toHaveLength(judged);
  });

  it("counts its trouble with the open ones and lists it on its own line alone, beside the others that are open", async () => {
    const parts = shopWhoseTrunkBreaks();
    const { world, project } = parts;
    const app = testApplication({ ...parts, troubles: new TroublesSaidOnce(() => {}) });
    const keeping = await keepOpenTroubles(app, () => {});
    breakTrunk(world);
    await workOnRequests(app, books, maps, prices);
    app.troubles.tell(subjectThatMayWorkAgain("the disk"), ["The disk is short."]);
    await keeping.endAfterLastWrite();

    const [counts, red, ...rest] = await listLinesOfProjectStatus(app, project);
    expect([counts, red]).toEqual([
      "3 under way, 0 merged in the last 24 hours, 2 open troubles",
      redAt(world.trunk, 3),
    ]);
    expect(rest.slice(0, 3)).toEqual(await overview(app));
    expect(rest.slice(3)).toEqual([
      "open troubles, the oldest first:",
      expect.stringMatching(/^ {2}since \S+: The disk is short\.$/),
    ]);
  });

  it("says nothing of it when each refusal is of the change alone", async () => {
    const parts = shopWhoseTrunkBreaks({
      policy: policyWith({ maxAttemptsPerStep: 1, replan: { times: 0 } }),
    });
    const { world, checks, project } = parts;
    const app = testApplication(parts);
    checks.onChecks = (commit) =>
      world.trunkOffers.commits.includes(commit) ? { kind: "passed" } : refusalBy("verify");
    await workOnRequests(app, books, maps);
    expect((await listLinesOfProjectStatus(app, project)).join("\n")).not.toMatch(
      /is red at|waiting for the trunk/,
    );
  });

  it("takes out of what the check reported all that commands a terminal", async () => {
    const parts = shopWhoseTrunkBreaks();
    const { world, checks, project } = parts;
    checks.onChecks = () =>
      refusalBy("verify", "\u001b[31mFAIL\u001b[0m a.test.ts\r\n\tat\u202e the end\u0007");
    const app = testApplication(parts);
    await workOnRequests(app, books, maps);
    expect((await listLinesOfProjectStatus(app, project))[1]).toBe(
      redAt(world.trunk, 2, "FAIL a.test.ts at the end"),
    );
  });

  it("says at which step a stream waits when the checks judge every step", async () => {
    const parts = { ...shopWhoseTrunkBreaks(), project: PROJECT_CHECKED_AFTER_EVERY_STEP };
    const app = testApplication(parts);
    breakTrunk(parts.world);
    await workOnRequests(app, books, maps);
    expect(whereEachIs(await overview(app))).toEqual([
      `books  ${WAITS}, step 1 of 1, attempt 2`,
      `maps  ${WAITS}, step 1 of 1, attempt 1`,
    ]);
  });

  it("says of a stream on its way into the trunk that it waits for the trunk, and gives it no place in the line", async () => {
    const policy = policyWith({ maxConcurrentStreams: 2, maxAttemptsPerStep: 1, replan: { times: 0 } });
    const parts = shopWhoseTrunkBreaks({ policy });
    const { world, clock } = parts;
    const app = testApplication(parts);
    let isTrunkAway = true;
    world.onIntegrate = (stream) => {
      if (isTrunkAway && stream === maps) throw new Error("The trunk does not answer.");
      return undefined;
    };
    await workOnRequests(app, maps);
    expect(whereEachIs(await overview(app))).toEqual(["maps  integrating, 1 of 1 in the line to the trunk"]);
    breakTrunk(world);
    await workOnRequests(app, books);
    isTrunkAway = false;
    await workAfter({ app, clock }, policy.effectTries.firstPauseSeconds * MS_PER_SECOND);
    expect(whereEachIs(await overview(app))[0]).toBe(`maps  ${WAITS}`);
  });
});
