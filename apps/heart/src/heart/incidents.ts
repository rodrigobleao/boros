import type { DetectorPass } from "../detectors";
import type { Heart } from "../heart";
import type { IncidentChange } from "../incidents";

/**
 * Incidents (HEART-98): the tick's detector signals become deduplicated incidents. What follows them (HEART-158):
 * one notification per state change, their issue, hourly comments on repeats, postmortems and the digest.
 */
export class HeartIncidents {
  /**
   * Follow one pass of the detector registry: open an incident per new problem, raise the count of a known one, and
   * resolve the ones whose detector stayed quiet long enough (heart problems' incidents too). Each state change is
   * followed up; an open incident that occurred again may get its hourly comment. A failure is reported and never
   * breaks the tick.
   */
  trackIncidents(this: Heart, pass: DetectorPass): IncidentChange[] {
    try {
      const changes = this.incidents.follow(pass, this.detectors.open());
      for (const c of changes)
        this.d.log?.warn(
          `incident ${c.incident.id} (${c.incident.detector}:${c.incident.key}) is ${c.to}: ${c.incident.summary}`,
        );
      for (const c of changes) this.followIncident(c);
      const changed = new Set(changes.map((c) => c.incident.id));
      for (const incident of this.incidents.open())
        if (incident.count > 1 && !changed.has(incident.id)) this.followRepeat(incident);
      return changes;
    } catch (e) {
      this.problem(e, "the incidents");
      return [];
    }
  }
}
