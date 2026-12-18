import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SettingsSchema } from "@boros/shared";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { incidentInDigest, incidentLevel, periodAt, pushes, route } from "./route";

const settings = SettingsSchema.parse(
  YAML.parse(readFileSync(join(import.meta.dirname, "../../../../brain/defaults.yaml"), "utf8")),
);
const n = settings.notifications;
// Local-time constructor: new Date(year, monthIndex, day, h, m). 2026-12-03 is a Thursday.
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m);

describe("periodAt", () => {
  it("resolves work, awake and sleep on a weekday", () => {
    expect(periodAt(at(3, 10), n.schedule, n.defaultPeriod)).toBe("work");
    expect(periodAt(at(3, 8, 30), n.schedule, n.defaultPeriod)).toBe("awake");
    expect(periodAt(at(3, 20), n.schedule, n.defaultPeriod)).toBe("awake");
    expect(periodAt(at(3, 23, 30), n.schedule, n.defaultPeriod)).toBe("sleep");
    expect(periodAt(at(4, 3), n.schedule, n.defaultPeriod)).toBe("sleep");
  });

  it("treats the weekend as awake during the day", () => {
    expect(periodAt(at(5, 10), n.schedule, n.defaultPeriod)).toBe("awake"); // Saturday
  });

  it("supports rules that cross midnight", () => {
    const rules = [{ days: ["thu" as const], from: "22:00", to: "02:00", period: "work" as const }];
    expect(periodAt(at(3, 23), rules, "sleep")).toBe("work");
    expect(periodAt(at(4, 1), rules, "sleep")).toBe("work"); // Friday 01:00 belongs to Thursday's rule
    expect(periodAt(at(4, 3), rules, "sleep")).toBe("sleep");
  });
});

describe("route", () => {
  it("pushes by level: passive never, active in work and awake, time_sensitive always", () => {
    expect(route("card.blocked", at(3, 10), n).push).toBe(true); // active in work
    expect(route("card.blocked", at(3, 20), n).push).toBe(true); // active in awake
    expect(route("card.blocked", at(4, 3), n).push).toBe(false); // active in sleep
    expect(route("card.high_risk_approval", at(4, 3), n).push).toBe(true); // time_sensitive in sleep
    expect(route("card.finished", at(3, 10), n).push).toBe(false); // passive in work
  });

  it("never pushes a passive event in any period", () => {
    for (const period of ["work", "awake", "sleep"] as const) expect(pushes("passive", period)).toBe(false);
  });
});

describe("incident routing (HEART-183)", () => {
  it("pushes only a critical incident, in every period", () => {
    expect(incidentLevel("critical")).toBe("time_sensitive");
    expect(incidentLevel("warning")).toBe("passive");
    expect(incidentLevel("info")).toBe("passive");
    expect(route("heart.problem", at(4, 3), n, incidentLevel("critical")).push).toBe(true); // sleep
    expect(route("heart.problem", at(3, 10), n, incidentLevel("warning")).push).toBe(false); // work
  });

  it("routes with the level given for one notification over the event's configured level", () => {
    expect(route("card.finished", at(3, 10), n, "active")).toEqual({
      period: "work",
      level: "active",
      push: true,
    });
    expect(route("card.finished", at(3, 10), n)).toEqual({ period: "work", level: "passive", push: false });
  });

  it("puts only the incidents that never push in the digest", () => {
    expect(incidentInDigest("warning")).toBe(true);
    expect(incidentInDigest("info")).toBe(true);
    expect(incidentInDigest("critical")).toBe(false);
  });
});
