import type { Examinable, Finding } from "@boros/application";
import { type Machine, SUPPORTED_PLATFORM, stateOf, thisMachine } from "./service.ts";

/**
 * The service of the system that keeps boros serving: installed or not, running or not, as `boros
 * service status` knows it. Only macOS has one. A service that is not installed is no fault: boros
 * works when it is started by hand.
 */
export class ServiceCheckup implements Examinable {
  readonly about = "service";
  private readonly machine: Machine;

  constructor(machine: Machine = thisMachine()) {
    this.machine = machine;
  }

  async examine(): Promise<Finding[]> {
    const name = this.about;
    if (this.machine.platform !== SUPPORTED_PLATFORM) {
      const seen = `The service of boros is for macOS, and this system is ${this.machine.platform}: here boros works when it is started by hand, or by a service of your own making.`;
      return [{ name, status: "absent", seen }];
    }
    const state = stateOf(this.machine);
    if (state.status === "absent") {
      const seen = "The service is not installed: boros works when it is started by hand.";
      return [{ name, status: "absent", seen }];
    }
    if (state.status === "running") {
      const as = state.pid === undefined ? "" : `, as process ${state.pid}`;
      return [{ name, status: "ok", seen: `The service is installed and running${as}.` }];
    }
    return [
      {
        name,
        status: "wrong",
        seen: "The service is installed and is not running.",
        advice:
          "Read service.log in the data folder that the service was installed with, which says why it ended. Then run `boros service install` again with the same options.",
      },
    ];
  }
}
