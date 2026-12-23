import type { Examinable, Finding, Installed, ProjectConfig } from "@boros/application";
import { type Answered, docker } from "./container.ts";

/** How Docker is asked. A test brings one that answers what it says. */
export type AskDocker = (args: readonly string[]) => Promise<Answered>;

/**
 * The container that the gates of a project run in, for each project that names one: Docker
 * answers, and the image is on this machine. Docker is asked what it holds, and nothing is pulled,
 * built or run.
 */
export class ContainerCheckup implements Examinable {
  readonly about = "container";
  private readonly ask: AskDocker;

  constructor(ask: AskDocker = docker) {
    this.ask = ask;
  }

  examine({ projects }: Installed): Promise<Finding[]> {
    return Promise.all(projects.map((project) => this.of(project)));
  }

  private async of(project: ProjectConfig): Promise<Finding> {
    const about = { name: this.about, project: project.id };
    const image = project.container?.image;
    if (image === undefined) {
      const seen = "The project names no container: its gates run in the workspace.";
      return { ...about, status: "absent", seen };
    }
    if ((await this.ask(["image", "inspect", "--format", "{{.Id}}", image])).ok) {
      return { ...about, status: "ok", seen: `Docker answers, and the image ${image} is on this machine.` };
    }
    const server = await this.ask(["version", "--format", "{{.Server.Version}}"]);
    if (!server.ok) {
      return {
        ...about,
        status: "wrong",
        seen: "The gates of the project run in a container, and Docker does not answer.",
        said: server.said,
        advice: "Install Docker, or start it, and run the check again.",
      };
    }
    return {
      ...about,
      status: "wrong",
      seen: `Docker answers, and the image ${image} is not on this machine: the gates of the project cannot run.`,
      advice:
        "Pull that image or build it. boros pulls none: which code runs here is for its owner to decide.",
    };
  }
}
