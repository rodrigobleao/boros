import { useParams } from "@tanstack/react-router";
import { Activity } from "../components/Activity";

export function ActivityPage() {
  const { project } = useParams({ from: "/shell/p/$project/activity" });
  return <Activity project={project} />;
}
