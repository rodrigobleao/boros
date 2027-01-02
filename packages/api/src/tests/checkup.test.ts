import { type Finding, PublicFindingSchema } from "@boros/application";
import { partThatFails, partThatFinds, TEST_POLICY, TEST_PROJECT } from "@boros/application/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { CheckupSchema } from "../checkup.ts";
import { type Served, SIBLING_PROJECT, serve } from "../testing/served.ts";

let served: Served;
beforeEach(async () => {
  served = await serve();
});
afterEach(() => served.close());

const SECRET = "ghp_a-secret-that-a-program-printed";
const HOME_PATH = "/home/ana/work/shop.git";

const GIT: Finding = { name: "git", status: "ok", seen: "git 2.50.0 is here.", said: `token ${SECRET}` };
const REPOSITORY: Finding = {
  name: "repository",
  project: TEST_PROJECT.id,
  status: "wrong",
  seen: "The repository of the project is not there.",
  where: HOME_PATH,
  said: `fatal: not a git repository: ${HOME_PATH}`,
  advice: "Run `boros init` with this project file.",
};
const REMOTE: Finding = {
  name: "remote",
  project: SIBLING_PROJECT.id,
  status: "absent",
  seen: "The project names no remote.",
};

const LOG: Finding = {
  name: "service log",
  status: "warn",
  seen: "The service log has grown past its limit.",
  where: `${HOME_PATH}/service.log`,
  said: `token ${SECRET}`,
  advice: "Move the log aside.",
};

const ask = () => served.call("ana", "GET", "/v1/checkup");

describe("the look at the installation, through the API", () => {
  it("answers what every part found, in order, and whether boros can work", async () => {
    served.app.parts.push(partThatFinds("git", [GIT]), partThatFinds("repository", [REPOSITORY, REMOTE]));
    const response = await ask();

    expect(response.status).toBe(200);
    expect(CheckupSchema.parse(await response.json())).toEqual({
      canWork: false,
      findings: [
        { name: "git", status: "ok", seen: "git 2.50.0 is here." },
        {
          name: "repository",
          project: "shop",
          status: "wrong",
          seen: "The repository of the project is not there.",
          advice: "Run `boros init` with this project file.",
        },
        { name: "remote", project: "blog", status: "absent", seen: "The project names no remote." },
      ],
    });
  });

  it("says that boros can work when nothing is wrong", async () => {
    served.app.parts.push(partThatFinds("git", [GIT]), partThatFinds("remote", [REMOTE]));
    expect(await (await ask()).json()).toMatchObject({ canWork: true });
  });

  it("answers a warning with its advice, without its path or what was said, and says that boros can work", async () => {
    served.app.parts.push(partThatFinds("service log", [LOG]), partThatFinds("git", [GIT]));
    const response = await ask();
    const sent = await response.text();

    expect(response.status).toBe(200);
    expect(sent).not.toContain(SECRET);
    expect(sent).not.toContain(HOME_PATH);
    expect(CheckupSchema.parse(JSON.parse(sent))).toStrictEqual({
      canWork: true,
      findings: [
        {
          name: "service log",
          status: "warn",
          seen: "The service log has grown past its limit.",
          advice: "Move the log aside.",
        },
        { name: "git", status: "ok", seen: "git 2.50.0 is here." },
      ],
    });
  });

  it("never sends a path of the machine or what a program said, whatever a part put there", async () => {
    served.app.parts.push(
      partThatFinds("git", [GIT, REPOSITORY]),
      partThatFails("sandbox", new Error(`spawn ${HOME_PATH} with ${SECRET}`)),
    );
    const sent = await (await ask()).text();

    expect(sent).not.toContain(SECRET);
    expect(sent).not.toContain(HOME_PATH);
    const { findings } = CheckupSchema.parse(JSON.parse(sent));
    for (const finding of findings) {
      expect(Object.keys(finding).sort()).toEqual(
        [
          "name",
          "seen",
          "status",
          ...("project" in finding ? ["project"] : []),
          ...(finding.status === "wrong" ? ["advice"] : []),
        ].sort(),
      );
    }
    expect(findings[2]).toEqual({
      name: "sandbox",
      status: "wrong",
      seen: "This could not be looked at: the check itself failed.",
      advice:
        "Run the check again. If it fails the same way, what it said is where to look, and it is worth reporting.",
    });
  });

  it("tells the parts every project that this boros works on, with its policy and what a run may touch", async () => {
    const part = partThatFinds("git", []);
    served.app.parts.push(part);
    expect(await (await ask()).json()).toEqual({ canWork: true, findings: [] });

    expect(part.asked).toHaveLength(1);
    expect(part.asked[0]?.projects.map((project) => project.id)).toEqual(["shop", "blog"]);
    expect(part.asked[0]?.policy).toEqual(TEST_POLICY);
    expect(part.asked[0]?.isolation).toEqual(served.app.isolation);
    expect(part.asked[0]?.writtenIsolation).toBe(served.app.writtenIsolation);
  });

  it("is for whoever holds a token, and takes no other method", async () => {
    expect((await served.call(undefined, "GET", "/v1/checkup")).status).toBe(401);
    expect((await served.call("ana", "POST", "/v1/checkup", {})).status).toBe(405);
  });

  it("is in the document of the API, with the shape of a finding that may leave the machine", async () => {
    const DocumentSchema = z.object({
      paths: z.record(
        z.string(),
        z.record(
          z.string(),
          z.object({
            operationId: z.string(),
            summary: z.string(),
            responses: z.record(z.string(), z.unknown()),
          }),
        ),
      ),
    });
    const document = DocumentSchema.parse(
      await (await served.call(undefined, "GET", "/v1/openapi.json")).json(),
    );
    const described = document.paths["/v1/checkup"]?.["get"];

    expect(described?.operationId).toBe("checkInstallation");
    expect(described?.summary).toBe(
      "Looks at the machine and at every project, and says of each part whether boros has what it needs there and what to do about what is wrong. It changes nothing and spends nothing.",
    );
    const answer = JSON.stringify(described?.responses["200"]);
    expect(answer).toContain('"canWork"');
    expect(answer).toContain('"advice"');
    expect(answer).not.toContain('"where"');
    expect(answer).not.toContain('"said"');
    expect(PublicFindingSchema.safeParse(REPOSITORY).success).toBe(false);
  });
});
