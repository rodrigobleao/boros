import { MS_PER_SECOND } from "@boros/kernel";

/** The files of a job, all in its own folder. */
export const SPAWNED_FILE = "spawned";
export const JOB_FILE = "job.json";
export const ALIVE_FILE = "alive";
export const RESULT_FILE = "result.json";
export const OUTPUT_FILE = "output.log";
export const COMMAND_FILE = "command.json";
export const PROCESSES_FILE = "processes.json";
export const ENDINGS_FILE = "endings.json";
export const NOTES_OF_START_FILE = "start.json";
export const OWN_EXIT_FILE = "exit.json";
export const LOST_STARTS_FILE = "lost.json";
export const LOOKS_FILE = "looks.json";
export const ENDED_FOR_NOW_FILE = "ended-for-now";

// why: the id of a start goes after what else the folder says of it, and its result last, or a death in between makes another start of it; held by "is one and says the same, whichever file of it was the last that boros took away"
export const FILES_OF_ONE_START = [
  JOB_FILE,
  ALIVE_FILE,
  PROCESSES_FILE,
  SPAWNED_FILE,
  RESULT_FILE,
  ENDED_FOR_NOW_FILE,
];

export const MOST_LOOKS_KEPT_OF_START = 20;
export const LONGEST_TEXT_OF_LOOK_CHARS = 500;

export const NEVER_NAMED = "ended before naming itself";

export const LONGEST_OUTPUT_END_BYTES = 4 * 1024;

export const OWNER_ONLY_FILE_MODE = 0o600;
export const OWNER_ONLY_FOLDER_MODE = 0o700;

/**
 * The mark that a job was told to stop for good. It is never taken away: the folder of a job is
 * named after the one thing that asked for it, and that thing is not asked for again.
 */
export const STOP_FILE = "stopped";

/** Set for a job that leads its own group of processes, and so may end the whole group. */
export const LEADER_VARIABLE = "BOROS_JOB_LEADER";

/** Holds the path of a stop mark that the job shares with others, when it has one. */
export const SHARED_STOP_VARIABLE = "BOROS_JOB_SHARED_STOP";

export const MARKS_VARIABLE = "BOROS_JOB_MARKS";

/** How often a job looks whether it was told to stop. Often: whoever stops it is waiting. */
export const STOP_POLL_MS = 250;

/**
 * How long a job that was told to stop has to end by itself, before it is ended. It is more than
 * the time a run is given to say what it consumed, which is the reason to wait at all.
 */
export const STOP_GRACE_MS = 25 * MS_PER_SECOND;

/** How often a job says it is alive. */
export const HEARTBEAT_MS = 2 * MS_PER_SECOND;

// why: a job that lives signals within the pause, though one of its signs is missed; held by "is running when its last sign of life is just older than two heartbeats, whatever two looks say"
export const PAUSE_BEFORE_SECOND_LOOK_MS = 2 * HEARTBEAT_MS + MS_PER_SECOND;

/**
 * A process left behind by a dead job started while the job was alive: no later than its last sign
 * of life, plus one heartbeat and the precision of the start times the system reports.
 */
export const ORPHAN_MARGIN_MS = HEARTBEAT_MS + 2 * MS_PER_SECOND;

/** How long a job has to name itself after it was spawned. A cold start of Node takes a fraction of this. */
export const STARTUP_GRACE_MS = 60 * MS_PER_SECOND;

/** How long to wait for the processes of a job to disappear after they were killed. */
export const REAP_TIMEOUT_MS = 10 * MS_PER_SECOND;

/**
 * How often whoever waits for a job looks at it: often at first, because most jobs are short, and
 * then less and less, because a long one is not worth a look every moment.
 */
export const FIRST_POLL_MS = 20;
export const SLOWEST_POLL_MS = 1_000;
export const POLL_GROWTH = 1.5;

/** How often to look again at processes that were told to end. */
export const REAP_POLL_MS = 50;

/** How long the system may take to list its processes. */
export const PROCESS_LIST_TIMEOUT_MS = 5 * MS_PER_SECOND;

export const PAUSE_AFTER_NO_ANSWER_MS = 200;

export const LOOKS_BEFORE_GIVING_UP = 3;

export const LARGEST_PROCESS_LIST_BYTES = 256 * 1024 * 1024;

export const PROCESS_LOOK_INTERVAL_MS = 2 * MS_PER_SECOND;
