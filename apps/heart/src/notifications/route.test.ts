import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SettingsSchema } from "@boros/shared";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { periodAt, route } from "./route";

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
  it("pushes only the priorities enabled for the period", () => {
    expect(route("card.finished", at(3, 10), n).push).toBe(true); // medium in work
    expect(route("card.finished", at(4, 3), n).push).toBe(false); // medium in sleep
    expect(route("card.high_risk_approval", at(4, 3), n).push).toBe(true); // high in sleep
    expect(route("card.started", at(3, 20), n).push).toBe(false); // low in awake
  });
});
