import { join } from "node:path";
import type { Examinable, Finding, Installed, Isolation } from "@boros/application";
import { POLICY_FILE } from "../constants.ts";
import type { Machine } from "../service/service.ts";
import { installedServiceList } from "../service/service-installed.ts";
import { type ServiceFiles, serviceFilesOf } from "../service/service-plist.ts";

type Words = { readonly closed: string; readonly open: string; readonly startAgain: string };

const CALLS =
  "where the machine is not Linux, what the gates and the runs start may call every service that listens on this machine";

const OF_THIS_BOROS: Words = {
  closed: "This boros serves its API, and its policy keeps the local ports closed to the gates and the runs.",
  open: `The policy of this boros opens the local ports, and it serves its API: ${CALLS}, the API of this boros among them.`,
  startAgain:
    "start this boros again, with `boros service install` and the same options when it is the service, or with `boros serve`",
};

const OF_THE_SERVICE: Words = {
  closed:
    "The installed service serves the API of boros, and the policy it is started with keeps the local ports closed to the gates and the runs.",
  open: `The policy that the installed service is started with opens the local ports, and the service serves the API of boros: ${CALLS}, that API among them.`,
  startAgain: "start the service again with `boros service install` and the same options",
};

const NOT_SEEN =
  "No service of boros is installed, and a `boros serve` started by hand is not seen from here: such a boros says whether its policy opens the local ports in its own look, `GET /v1/checkup`.";

const NOT_JUDGED =
  "The installed service serves the API of boros, and is started with another policy file than the one this look read: whether that policy opens the local ports to the gates and the runs is not judged here.";

const LOOK_WITH_ITS_POLICY =
  "Look again with `--policy` naming the policy file of the service, which this finding names, or install the service again with `boros service install` and the policy file you mean.";

function policyFileOfService({ dataDir, policyFile }: ServiceFiles): string {
  return policyFile ?? join(dataDir, POLICY_FILE);
}

export class LocalPortsCheckup implements Examinable {
  readonly about = "local ports";
  private readonly serving: boolean;
  private readonly machine: Machine;

  constructor(serving: boolean, machine: Machine) {
    this.serving = serving;
    this.machine = machine;
  }

  async examine(installed: Installed): Promise<Finding[]> {
    if (installed.isolation === undefined) return [];
    if (this.serving) return [this.findingOf(installed.isolation, OF_THIS_BOROS)];
    const list = installedServiceList(this.machine);
    if (list === undefined) return [{ name: this.about, status: "absent", seen: NOT_SEEN }];
    const where = policyFileOfService(serviceFilesOf(list));
    if (where !== installed.policyFile) {
      return [{ name: this.about, where, status: "warn", seen: NOT_JUDGED, advice: LOOK_WITH_ITS_POLICY }];
    }
    return [this.findingOf(installed.isolation, OF_THE_SERVICE, where)];
  }

  private findingOf(isolation: Isolation, words: Words, where?: string): Finding {
    const name = this.about;
    if (!isolation.localPorts) return { name, status: "ok", seen: words.closed };
    const advice = `Set \`isolation.localPorts\` to false in the policy file, or leave it out, and ${words.startAgain}, unless the tests of a project start a server of their own. Keeping the ports open is your choice to make knowingly.`;
    return { name, status: "warn", seen: words.open, advice, ...(where === undefined ? {} : { where }) };
  }
}
