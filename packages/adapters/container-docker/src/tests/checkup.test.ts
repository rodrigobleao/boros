import { ProjectConfigSchema } from "@boros/application";
import { describe, expect, it } from "vitest";
import { ContainerCheckup } from "../checkup.ts";
import type { Answered } from "../container.ts";

const PLAIN = ProjectConfigSchema.parse({ id: "blog", organization: "acme", repository: "/blog.git" });
const CONTAINED = ProjectConfigSchema.parse({
  id: "shop",
  organization: "acme",
  repository: "/shop.git",
  container: { image: "ghcr.io/acme/shop-gates:3" },
});

/** A Docker that answers each of its verbs as a test says, and writes down what it was asked. */
function dockerThat(answers: Readonly<Record<string, Answered>>) {
  const asked: string[] = [];
  return {
    asked,
    ask: async (args: readonly string[]) => {
      asked.push(args.join(" "));
      return answers[args[0] ?? ""] ?? { ok: false, said: "" };
    },
  };
}

const YES = { ok: true, said: "sha256:1" };

describe("a look at the container of the gates", () => {
  it("names itself, and has nothing to look at for a project that names no container", async () => {
    const docker = dockerThat({});
    const part = new ContainerCheckup(docker.ask);
    expect(part.about).toBe("container");
    expect(await part.examine({ projects: [PLAIN] })).toEqual([
      {
        name: "container",
        project: "blog",
        status: "absent",
        seen: "The project names no container: its gates run in the workspace.",
      },
    ]);
    expect(docker.asked).toEqual([]);
  });

  it("is ok when Docker holds the image, which it is asked and nothing more", async () => {
    const docker = dockerThat({ image: YES });
    expect(await new ContainerCheckup(docker.ask).examine({ projects: [CONTAINED] })).toEqual([
      {
        name: "container",
        project: "shop",
        status: "ok",
        seen: "Docker answers, and the image ghcr.io/acme/shop-gates:3 is on this machine.",
      },
    ]);
    expect(docker.asked).toEqual(["image inspect --format {{.Id}} ghcr.io/acme/shop-gates:3"]);
  });

  it("is wrong when the image is not here, and says that boros pulls none", async () => {
    const docker = dockerThat({
      image: { ok: false, said: "No such image" },
      version: { ok: true, said: "29.1" },
    });
    expect(await new ContainerCheckup(docker.ask).examine({ projects: [CONTAINED] })).toEqual([
      {
        name: "container",
        project: "shop",
        status: "wrong",
        seen: "Docker answers, and the image ghcr.io/acme/shop-gates:3 is not on this machine: the gates of the project cannot run.",
        advice:
          "Pull that image or build it. boros pulls none: which code runs here is for its owner to decide.",
      },
    ]);
    expect(docker.asked).toEqual([
      "image inspect --format {{.Id}} ghcr.io/acme/shop-gates:3",
      "version --format {{.Server.Version}}",
    ]);
  });

  it("is wrong when Docker does not answer, with what it said", async () => {
    const docker = dockerThat({ version: { ok: false, said: "Cannot connect to the Docker daemon" } });
    expect(await new ContainerCheckup(docker.ask).examine({ projects: [CONTAINED] })).toEqual([
      {
        name: "container",
        project: "shop",
        status: "wrong",
        seen: "The gates of the project run in a container, and Docker does not answer.",
        said: "Cannot connect to the Docker daemon",
        advice: "Install Docker, or start it, and run the check again.",
      },
    ]);
  });

  it("looks at every project, in the order they were given", async () => {
    const found = await new ContainerCheckup(dockerThat({ image: YES }).ask).examine({
      projects: [CONTAINED, PLAIN],
    });
    expect(found.map((finding) => `${finding.project} ${finding.status}`)).toEqual([
      "shop ok",
      "blog absent",
    ]);
  });
});
