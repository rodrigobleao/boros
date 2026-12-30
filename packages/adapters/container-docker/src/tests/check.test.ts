import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ContainerSchema } from "@boros/application";
import { afterAll, describe, expect, it } from "vitest";
import { checkContainer, containerFor, containersWork, userFor } from "../container.ts";
import { harness } from "../testing/harness.ts";
import { TEST_IMAGE } from "../testing/image.ts";

const { root, requestFor, newFolder, inContainer, remove } = harness();
afterAll(remove);

/** These tests need Docker and their image. Where either is missing, they have nothing to prove. */
const available = await containersWork(TEST_IMAGE);

describe.skipIf(!available)("a round of gates that asks for a container", () => {
  it("is refused before any gate starts when the image is not on the machine: boros pulls none", async () => {
    const request = requestFor({ image: "boros-test/no-such-image:0.0.0" });
    await expect(checkContainer(request)).rejects.toThrow(
      "The image boros-test/no-such-image:0.0.0 is not on this machine. boros pulls no image",
    );
    await expect(checkContainer(requestFor({}))).resolves.toBeUndefined();
  });

  it("fails as Docker fails when the image goes missing after the check, and starts nothing", async () => {
    const { result, output } = await inContainer("echo RAN", { image: "boros-test/no-such-image:0.0.0" });
    expect(result).toMatchObject({ exitCode: 125, timedOut: false });
    expect(output).toContain("No such image");
    expect(output).not.toContain("RAN");
  });
});

describe("the Docker that a gate talks to", () => {
  it("is the one that boros talks to: what names it goes with the job, and nothing of it into the container", () => {
    const before = process.env["DOCKER_HOST"];
    process.env["DOCKER_HOST"] = "unix:///boros-test/the-docker-of-the-owner.sock";
    try {
      const dir = newFolder();
      const spec = { program: "true", args: [], cwd: root, env: { PATH: "/usr/bin" }, timeoutMs: 1_000 };
      const wrapped = containerFor(requestFor({ environment: { STORE_DIR: "/opt/store" } }))(spec, dir);
      expect(wrapped.env).toEqual({
        PATH: "/usr/bin",
        DOCKER_HOST: "unix:///boros-test/the-docker-of-the-owner.sock",
      });
      const run = JSON.parse(readFileSync(join(dir, "container.json"), "utf8"));
      expect(run.variables).toEqual({ STORE_DIR: "/opt/store" });
    } finally {
      if (before === undefined) delete process.env["DOCKER_HOST"];
      else process.env["DOCKER_HOST"] = before;
    }
  });

  it("is said not to answer when it does not, which is another thing than an image that is missing", async () => {
    const before = process.env["DOCKER_HOST"];
    process.env["DOCKER_HOST"] = "unix:///boros-test/no-docker-here.sock";
    try {
      await expect(checkContainer(requestFor({}))).rejects.toThrow(
        "The gates of the project run in a container, and Docker does not answer.",
      );
    } finally {
      if (before === undefined) delete process.env["DOCKER_HOST"];
      else process.env["DOCKER_HOST"] = before;
    }
  });
});

describe("the repository of the project, which a round of gates names", () => {
  it("is told to no container, on its command line or in the file that says how it is run", () => {
    const dir = newFolder();
    const spec = { program: "true", args: [], cwd: root, env: {}, timeoutMs: 1_000 };
    const request = requestFor({});
    const wrapped = containerFor(request)(spec, dir);
    expect(JSON.stringify(wrapped)).not.toContain(request.repository);
    expect(readFileSync(join(dir, "container.json"), "utf8")).not.toContain(request.repository);
  });
});

describe("who runs the commands when the project does not say", () => {
  it("is the user that runs boros, and never the administrator", () => {
    expect(userFor(501, 20)).toBe("501:20");
    expect(userFor(0, 0)).toBe("65534:65534");
    expect(userFor(undefined, undefined)).toBe("65534:65534");
    expect(userFor(1001, undefined)).toBe("65534:65534");
  });
});

describe("a round of gates that does not ask for a container", () => {
  it("is not given one", () => {
    const { inContainer: _, ...plain } = requestFor({});
    expect(() => containerFor(plain)).toThrow("not asked to run in a container");
  });

  it("is refused when the folder of its files cannot be told to Docker", () => {
    const request = requestFor({});
    const odd = {
      ...request,
      inContainer: { container: ContainerSchema.parse({ image: TEST_IMAGE }), tree: "/data/a,b" },
    };
    expect(() => containerFor(odd)).toThrow(
      "/data/a,b has a comma or a quote in its name, and cannot be given to a container.",
    );
  });

  it("is refused when the file of its change cannot be told to Docker", () => {
    const odd = { ...requestFor({}), patch: '/data/a "b".patch' };
    expect(() => containerFor(odd)).toThrow(
      '/data/a "b".patch has a comma or a quote in its name, and cannot be given to a container.',
    );
  });
});
