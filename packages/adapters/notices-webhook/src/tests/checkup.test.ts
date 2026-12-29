import { ProjectConfigSchema } from "@boros/application";
import { describe, expect, it } from "vitest";
import { NoticesCheckup } from "../checkup.ts";

const shop = (notices?: object) =>
  ProjectConfigSchema.parse({ id: "shop", organization: "acme", repository: "/shop.git", notices });

const SIGNED = shop({ url: "https://example.test/hook", secretVariable: "SHOP_NOTICE_SECRET" });

describe("a look at the notices of a project", () => {
  it("names itself, and has nothing to look at for a project that names no address", async () => {
    const part = new NoticesCheckup({});
    expect(part.about).toBe("notices");
    expect(await part.examine({ projects: [shop()] })).toEqual([
      {
        name: "notices",
        project: "shop",
        status: "absent",
        seen: "The project names no address for notices.",
      },
    ]);
  });

  it("is ok with notices that nothing signs", async () => {
    expect(
      await new NoticesCheckup({}).examine({ projects: [shop({ url: "https://example.test/hook" })] }),
    ).toEqual([
      {
        name: "notices",
        project: "shop",
        status: "ok",
        seen: "The notices of the project go to its address unsigned: it names no variable that signs them.",
      },
    ]);
  });

  it("is ok when the variable that signs them is set, and never says its value", async () => {
    const found = await new NoticesCheckup({ SHOP_NOTICE_SECRET: "hunter2-of-the-test" }).examine({
      projects: [SIGNED],
    });
    expect(found).toEqual([
      {
        name: "notices",
        project: "shop",
        status: "ok",
        seen: "The variable SHOP_NOTICE_SECRET, which signs the notices, is set.",
      },
    ]);
    expect(JSON.stringify(found)).not.toContain("hunter2");
  });

  it("is wrong when the variable is not set, or is empty, and says both ways out", async () => {
    const wrong = [
      {
        name: "notices",
        project: "shop",
        status: "wrong",
        seen: "The variable SHOP_NOTICE_SECRET, which signs the notices of the project, is not set where boros runs: no notice would be sent.",
        advice:
          "Set SHOP_NOTICE_SECRET in the environment that boros is started in, or take `notices.secretVariable` out of the project file to send the notices unsigned.",
      },
    ];
    expect(await new NoticesCheckup({}).examine({ projects: [SIGNED] })).toEqual(wrong);
    expect(await new NoticesCheckup({ SHOP_NOTICE_SECRET: "" }).examine({ projects: [SIGNED] })).toEqual(
      wrong,
    );
  });

  it("reads the environment of boros when it is given no other, for every project in order", async () => {
    process.env["BOROS_TEST_NOTICE_SECRET"] = "set-by-the-test";
    try {
      const other = shop({ url: "https://example.test/hook", secretVariable: "BOROS_TEST_NOTICE_SECRET" });
      const found = await new NoticesCheckup().examine({ projects: [other, shop()] });
      expect(found.map((finding) => finding.status)).toEqual(["ok", "absent"]);
    } finally {
      delete process.env["BOROS_TEST_NOTICE_SECRET"];
    }
  });
});
