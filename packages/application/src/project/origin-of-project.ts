import type { Origin } from "../ports.ts";
import type { ProjectConfig } from "./project.ts";

export function originOfProject({ organization, id }: ProjectConfig): Origin {
  return { organization, project: id };
}
