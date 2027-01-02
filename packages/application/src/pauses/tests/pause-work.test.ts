import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Work } from "../../ports.ts";
import type { ProjectConfig } from "../../project/project.ts";
import { nameRehearsal } from "../../queue/rehearsal.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import {
  drainOn,
  ON_BLOG,
  ON_INSTALLATION,
  ON_SHOP,
  readOrdersIn,
} from "../../testing/orders-to-hold-back.ts";
import { liftPauseOn, pauseOn } from "../../testing/pauses-given.ts";
import { TEST_PROJECT } from "../../testing/projects.ts";
import { oneStep, plan, stream } from "../../testing/requests.ts";
import { BLOG, ofBlog, planInBlog, withBlogBesideShop } from "../../testing/stopped-queues.ts";
import { endWorkUnderPauses, giveOrderToPause } from "../pause-work.ts";

const workNamed = (kind: Work["kind"], name: string, id: string): Work => ({
  kind,
  ref: { stream: StreamIdSchema.parse(name), id: EffectIdSchema.parse(id) },
});

function everyKindOfWorkOf(app: TestApplication, project: ProjectConfig, name: string): Work[] {
  return [
    workNamed("run", name, `run-of-${name}`),
    workNamed("gates", name, `gates-of-${name}`),
    workNamed("run", project.id, "propose-5-1"),
    workNamed("run", project.id, "propose-issues-5-1"),
    workNamed("gates", nameRehearsal(app.ids, project).stream, "gates-of-the-rehearsal"),
  ];
}

const OF_NO_PROJECT = workNamed("run", "nobody-knows-it", "run-1");

async function installationWithWorkUnderWay() {
  const app = withBlogBesideShop(testApplication({}));
  await plan(app, stream, oneStep);
  await planInBlog(app);
  const ofShop = everyKindOfWorkOf(app, TEST_PROJECT, stream);
  const ofBlogs = everyKindOfWorkOf(app, BLOG, ofBlog);
  app.world.left = [...ofShop, ...ofBlogs, OF_NO_PROJECT];
  return { app, ofShop, ofBlogs };
}

describe("a pause that is given", () => {
  it.each([
    { of: "a project", scope: ON_SHOP, ended: 5, leaves: "ofShop" },
    { of: "another project", scope: ON_BLOG, ended: 5, leaves: "ofBlogs" },
  ] as const)(
    "to $of ends the work of its streams, its readings and its rehearsal, and none of another project",
    async ({ scope, ended, leaves }) => {
      const { app, ...works } = await installationWithWorkUnderWay();
      const others = app.world.left.filter((work) => !works[leaves].includes(work));
      expect(await giveOrderToPause(app, scope)).toMatchObject({ kind: "given", ended, notEnded: [] });
      expect(await app.world.list()).toEqual(others);
      expect(app.world.stopped).toEqual([]);
      for (const work of works[leaves]) expect(await app.world.wasEndedForNow(work)).toBe(true);
    },
  );

  it("to the installation ends everything that is listed, also what is of no project that is known", async () => {
    const { app } = await installationWithWorkUnderWay();
    expect(await giveOrderToPause(app, ON_INSTALLATION)).toMatchObject({ kind: "given", ended: 11 });
    expect(await app.world.list()).toEqual([]);
    expect(app.world.stopped).toEqual([]);
  });

  it("twice ends what is left the second time, and is the same order", async () => {
    const { app, ofShop } = await installationWithWorkUnderWay();
    const { order } = { order: undefined, ...(await giveOrderToPause(app, ON_SHOP)) };
    app.world.left.push(...ofShop.slice(0, 1));
    expect(await giveOrderToPause(app, ON_SHOP)).toEqual({
      kind: "stood_already",
      order,
      ended: 1,
      notEnded: [],
    });
    expect(await giveOrderToPause(app, ON_SHOP)).toMatchObject({ kind: "stood_already", ended: 0 });
    expect(await readOrdersIn(app.store, ON_SHOP)).toHaveLength(1);
  });

  it("is recorded before anything is ended", async () => {
    const { app } = await installationWithWorkUnderWay();
    const { endForNow } = app.world;
    const standing: number[] = [];
    app.world.endForNow = async (work) => {
      standing.push((await readOrdersIn(app.store, ON_SHOP)).length);
      return endForNow.call(app.world, work);
    };
    await giveOrderToPause(app, ON_SHOP);
    expect(standing).toEqual([1, 1, 1, 1, 1]);
  });

  it("takes the place of a drain, and ends what that let go on", async () => {
    const { app } = await installationWithWorkUnderWay();
    await drainOn(app, ON_SHOP);
    expect(await giveOrderToPause(app, ON_SHOP)).toMatchObject({
      kind: "given",
      order: { kind: "pause" },
      ended: 5,
    });
  });

  it("ends the others when one cannot be ended, and says which one and why", async () => {
    const { app } = await installationWithWorkUnderWay();
    const { endForNow } = app.world;
    app.world.endForNow = async (work) => {
      if (work.ref.id === `run-of-${stream}`) throw new Error("They do not end.");
      return endForNow.call(app.world, work);
    };
    expect(await giveOrderToPause(app, ON_SHOP)).toMatchObject({
      kind: "given",
      ended: 4,
      notEnded: ["The run run-of-stream-1 of the stream stream-1 may still go on: They do not end."],
    });
  });

  it("ends nothing more once the pause was lifted while it ended the work before", async () => {
    const { app } = await installationWithWorkUnderWay();
    const { endForNow } = app.world;
    app.world.endForNow = async (work) => {
      await liftPauseOn(app, ON_INSTALLATION);
      return endForNow.call(app.world, work);
    };
    expect(await giveOrderToPause(app, ON_INSTALLATION)).toMatchObject({ ended: 1 });
    expect(await app.world.list()).toHaveLength(10);
  });

  it("to a project ends nothing of another one that is paused too", async () => {
    const { app, ofBlogs } = await installationWithWorkUnderWay();
    await pauseOn(app, ON_BLOG);
    expect(await giveOrderToPause(app, ON_SHOP)).toMatchObject({ ended: 5 });
    expect(await app.world.list()).toEqual([...ofBlogs, OF_NO_PROJECT]);
  });
});

describe("work of no project that is known, at a pass", () => {
  it.each([
    { stands: "a pause of a project alone", ofInstallation: async () => {} },
    {
      stands: "a pause of a project beside a drain of the installation",
      ofInstallation: (app: TestApplication) => drainOn(app, ON_INSTALLATION),
    },
    {
      stands: "a pause of a project after one of the installation that was lifted",
      ofInstallation: async (app: TestApplication) => {
        await pauseOn(app, ON_INSTALLATION);
        await liftPauseOn(app, ON_INSTALLATION);
      },
    },
  ])("is left alone under $stands", async ({ ofInstallation }) => {
    const { app, ofBlogs } = await installationWithWorkUnderWay();
    await pauseOn(app, ON_SHOP);
    await ofInstallation(app);
    await endWorkUnderPauses(app);
    expect(await app.world.list()).toEqual([...ofBlogs, OF_NO_PROJECT]);
  });

  it("is ended under a pause of the installation", async () => {
    const { app } = await installationWithWorkUnderWay();
    await pauseOn(app, ON_INSTALLATION);
    await endWorkUnderPauses(app);
    expect(await app.world.list()).toEqual([]);
  });
});
