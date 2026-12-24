import type { Examinable, Finding } from "@boros/application";
import { DEFAULT_LISTEN } from "./serve.ts";
import { agentOf, type Machine } from "./service.ts";
import { problemWithAddress } from "./service-problems.ts";

type ListenAddress = {
  readonly address: string;
  readonly origin: string;
  readonly advice: string;
  readonly where?: string;
};

const ADVICE_FOR_SERVICE = `Run \`boros service install\` again with the same options and an address on this machine, as in \`--listen ${DEFAULT_LISTEN}\`.`;
const ADVICE_FOR_COMMAND_LINE = `Name an address on this machine, as in \`--listen ${DEFAULT_LISTEN}\`, or leave \`--listen\` out.`;

export class ListenCheckup implements Examinable {
  readonly about = "listen address";
  private readonly commandLineAddress: string;
  private readonly machine: Machine;

  constructor(commandLineAddress: string, machine: Machine) {
    this.commandLineAddress = commandLineAddress;
    this.machine = machine;
  }

  async examine(): Promise<Finding[]> {
    const { address, origin, advice, where } = this.findListenAddress();
    const about = { name: this.about, where };
    const problem = problemWithAddress(address);
    if (problem === undefined) {
      const seen = `boros listens on ${address}, which is this machine only: the address ${origin}.`;
      return [{ ...about, status: "ok", seen }];
    }
    const seen = `boros refuses to listen on the address ${origin}. ${problem}`;
    return [{ ...about, status: "wrong", seen, said: address, advice }];
  }

  private findListenAddress(): ListenAddress {
    const agent = agentOf(this.machine);
    if (agent.listen !== undefined) {
      return {
        address: agent.listen,
        origin: "that the installed service is started with",
        advice: ADVICE_FOR_SERVICE,
        where: agent.file,
      };
    }
    return {
      address: this.commandLineAddress,
      origin:
        this.commandLineAddress === DEFAULT_LISTEN
          ? "that `boros serve` takes when its command line gives no other"
          : "that the command line gives with `--listen`",
      advice: ADVICE_FOR_COMMAND_LINE,
    };
  }
}
