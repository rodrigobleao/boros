import { describe, expect, it } from "vitest";
import { TROUBLE_SUBJECT_OF_THE_DISK } from "../disk.ts";
import { RecordedTroubles } from "./troubles.ts";

describe("troubles that are only written down", () => {
  it("keeps apart what runs, passes and readings of logs tell, from what a case about anything else reads", () => {
    const troubles = new RecordedTroubles();
    troubles.tell("the runtime claude", ["Not signed in."]);
    troubles.tell(TROUBLE_SUBJECT_OF_THE_DISK, []);
    troubles.tell("the log of the stream stream-1", []);
    troubles.tell("the map of the project shop", ["No git."]);

    expect(troubles.ofRuntimes).toEqual([{ about: "the runtime claude", wrong: ["Not signed in."] }]);
    expect(troubles.ofDisk).toEqual([{ about: TROUBLE_SUBJECT_OF_THE_DISK, wrong: [] }]);
    expect(troubles.ofLogs).toEqual([{ about: "the log of the stream stream-1", wrong: [] }]);
    expect(troubles.told).toEqual([{ about: "the map of the project shop", wrong: ["No git."] }]);
  });
});
