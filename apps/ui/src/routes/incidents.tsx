import { useParams } from "@tanstack/react-router";
import { Incidents } from "../components/Incidents";

export function IncidentsPage() {
  const { project } = useParams({ from: "/shell/p/$project/incidents" });
  return <Incidents project={project} />;
}
