import type { DetectorPass } from "../detectors";
import type { Heart } from "../heart";
import type { IncidentChange } from "../incidents";

/** Incidents (HEART-98): the tick's detector signals become deduplicated incidents. */
export class HeartIncidents {
  /**
   * Follow one pass of the detector registry: open an incident per new problem, raise the count of a known one, and
   * resolve the ones whose detector stayed quiet long enough. A failure is reported and never breaks the tick.
   */
  trackIncidents(this: Heart, pass: DetectorPass): IncidentChange[] {
    try {
      const changes = this.incidents.follow(pass, this.detectors.open());
      for (const c of changes)
        this.d.log?.warn(
          `incident ${c.incident.id} (${c.incident.detector}:${c.incident.key}) is ${c.to}: ${c.incident.summary}`,
        );
      return changes;
    } catch (e) {
      this.problem(e, "the incidents");
      return [];
    }
  }
}
