import type { ActivityPage, Incident, IncidentsView, NewEvent } from "@boros/shared";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { EventLog } from "../events/log";
import { activityRoutes } from "./activity-routes";

const opened: Db[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

const status = (card: string, to: "ready" | "done"): NewEvent => ({
  kind: "card.status_changed",
  project: "app",
  card,
  actor: "heart",
  data: { from: null, to },
});
const incident = (severity: "info" | "critical"): NewEvent => ({
  kind: "incident.changed",
  project: "app",
  card: null,
  actor: "heart",
  data: { incident: 1, detector: "ci", from: null, to: "open", severity, count: 1 },
});

function setup(open: Incident[] = []) {
  const db = new Db(":memory:");
  opened.push(db);
  const log = new EventLog(db);
  const app = new Hono();
  activityRoutes(app, {
    db: () => db,
    hasProject: (slug) => slug === "app",
    incidents: () => ({ open: () => open }),
  });
  const get = async <T>(path: string) => {
    const r = await app.request(path);
    return { status: r.status, body: (await r.json()) as T };
  };
  return { log, get };
}

describe("the activity API", () => {
  it("lists the newest events first", async () => {
    const t = setup();
    t.log.append(status("app#1", "ready"));
    t.log.append(status("app#2", "done"));
    const r = await t.get<ActivityPage>("/api/projects/app/activity");
    expect(r.body.rows.map((x) => x.card)).toEqual(["app#2", "app#1"]);
    expect(r.body.rows[0]?.text).toBe("moved to done");
  });

  it("filters by card", async () => {
    const t = setup();
    t.log.append(status("app#1", "ready"));
    t.log.append(status("app#2", "done"));
    const r = await t.get<ActivityPage>("/api/projects/app/activity?card=app%231");
    expect(r.body.rows.map((x) => x.card)).toEqual(["app#1"]);
  });

  it("filters by kind", async () => {
    const t = setup();
    t.log.append(status("app#1", "ready"));
    t.log.append(incident("info"));
    const r = await t.get<ActivityPage>("/api/projects/app/activity?kind=incident.changed");
    expect(r.body.rows.map((x) => x.kind)).toEqual(["incident.changed"]);
  });

  it("filters by severity", async () => {
    const t = setup();
    t.log.append(incident("critical"));
    t.log.append(status("app#1", "ready"));
    t.log.append(incident("info"));
    const r = await t.get<ActivityPage>("/api/projects/app/activity?severity=critical");
    expect(r.body.rows.map((x) => x.severity)).toEqual(["critical"]);
  });

  it("pages with before", async () => {
    const t = setup();
    for (const n of [1, 2, 3]) t.log.append(status(`app#${n}`, "ready"));
    const first = await t.get<ActivityPage>("/api/projects/app/activity?limit=2");
    expect(first.body.rows).toHaveLength(2);
    const next = await t.get<ActivityPage>(`/api/projects/app/activity?limit=2&before=${first.body.next}`);
    expect(next.body.rows.map((x) => x.card)).toEqual(["app#1"]);
    expect(next.body.next).toBeNull();
  });

  it("refuses an unknown project and a bad filter", async () => {
    const t = setup();
    expect((await t.get("/api/projects/nope/activity")).status).toBe(404);
    expect((await t.get("/api/projects/app/activity?kind=bogus")).status).toBe(400);
  });

  it("lists open incidents of the project with the operator record", async () => {
    const mine = { id: 1, project: "app", state: "open", count: 3 } as Incident;
    const other = { id: 2, project: "other", state: "open", count: 1 } as Incident;
    const t = setup([mine, other]);
    const r = await t.get<IncidentsView>("/api/projects/app/incidents");
    expect(r.body.incidents.map((i) => i.id)).toEqual([1]);
    expect(r.body.operator).toEqual([]);
  });
});
