import type { Examinable, Finding, Installed, ProjectConfig } from "@boros/application";

/**
 * The notices of a project that names an address for them: whether the variable that signs them is
 * set where boros runs. Nothing is sent to the address: whoever listens there would take it for a
 * notice.
 */
export class NoticesCheckup implements Examinable {
  readonly about = "notices";
  private readonly environment: Readonly<Record<string, string | undefined>>;

  constructor(environment: Readonly<Record<string, string | undefined>> = process.env) {
    this.environment = environment;
  }

  async examine({ projects }: Installed): Promise<Finding[]> {
    return projects.map((project) => this.of(project));
  }

  private of(project: ProjectConfig): Finding {
    const about = { name: this.about, project: project.id };
    const target = project.notices;
    if (!target) return { ...about, status: "absent", seen: "The project names no address for notices." };
    const variable = target.secretVariable;
    if (variable === undefined) {
      const seen =
        "The notices of the project go to its address unsigned: it names no variable that signs them.";
      return { ...about, status: "ok", seen };
    }
    if (this.environment[variable]) {
      return { ...about, status: "ok", seen: `The variable ${variable}, which signs the notices, is set.` };
    }
    return {
      ...about,
      status: "wrong",
      seen: `The variable ${variable}, which signs the notices of the project, is not set where boros runs: no notice would be sent.`,
      advice: `Set ${variable} in the environment that boros is started in, or take \`notices.secretVariable\` out of the project file to send the notices unsigned.`,
    };
  }
}
