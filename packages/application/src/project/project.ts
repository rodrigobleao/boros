import {
  GateNameSchema,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  OrganizationIdSchema,
  type ProjectId,
  ProjectIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import { GeneratedSchema, takeMarksOffGeneratedPaths } from "./generated.ts";
import { ImproveSchema } from "./improve.ts";
import { NoticesSchema, VARIABLE_NAME } from "./project-notices.ts";
import { ReadIssuesSchema } from "./read-issues.ts";

/** A gate is a command and its arguments. It is run as given, never through a shell. */
const MAX_COMMAND_PARTS = 32;
const MAX_COMMAND_PART_CHARS = 1_000;

const MIN_GATE_TIMEOUT_MS = MS_PER_SECOND;

/** Long enough for a full test suite, short enough that a hung gate is noticed. */
const DEFAULT_GATE_TIMEOUT_MS = 5 * MS_PER_MINUTE;
const MAX_GATE_TIMEOUT_MS = 30 * MS_PER_MINUTE;

/** More gates than this is a build system, not a set of checks. */
const MAX_GATES = 12;

const DEFAULT_TRUNK = "main";

const MIN_CHECKS_MINUTES = 1;

const DEFAULT_CHECKS_MINUTES = 60;
const MAX_CHECKS_MINUTES = 240;

const MIN_WAIT_FOR_CHECK_TO_START_MINUTES = 1;
const DEFAULT_WAIT_FOR_CHECK_TO_START_MINUTES = 240;
const MAX_WAIT_FOR_CHECK_TO_START_MINUTES = 1_440;

/** A check that a forge dropped once mostly runs the next time. Past a few times the forge is down, and asking only spends its minutes. */
const DEFAULT_CHECK_RERUNS = 2;
const MAX_CHECK_RERUNS = 5;

/**
 * A branch as git names one. It never starts with a dash, which git would read as an option, and
 * holds nothing that gives a second meaning to the place where boros writes it.
 */
const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const MAX_BRANCH_CHARS = 200;

/**
 * The address of a repository in the forms that carry nothing else: over HTTPS with no name or
 * secret in it, over SSH, or a folder of this machine. Git takes other forms that run a program.
 */
const REMOTE_ADDRESS =
  /^(?:https:\/\/[^@\s/]+\/[^\s]+|ssh:\/\/[^\s]+|[A-Za-z0-9_][A-Za-z0-9_.-]*@[A-Za-z0-9.-]+:[^\s]+|file:\/\/\/[^\s]+|\/[^\s]+)$/;
const MAX_ADDRESS_CHARS = 1_000;

/** The value of a variable is short enough to be a path or a flag. */
const MAX_VARIABLE_CHARS = 2_000;
const MAX_VARIABLES = 50;

/**
 * A name as GitHub gives one to a person or an organization: letters, digits and single dashes,
 * with no dash first or last. Nothing else is taken, so that a name stands in an address as it is.
 */
const GITHUB_LOGIN = /^[A-Za-z0-9](?:-?[A-Za-z0-9])*$/;
const MAX_LOGIN_CHARS = 39;

/**
 * A repository of GitHub: who it belongs to, a slash, and its name, which holds letters, digits,
 * dots, dashes and underscores. A name made of dots alone is a folder in an address, and is refused.
 */
const GITHUB_REPOSITORY = /^[A-Za-z0-9](?:-?[A-Za-z0-9])*\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/;

/** The longest owner, the slash, and the longest name that GitHub gives a repository. */
const MAX_REPOSITORY_CHARS = 140;

/**
 * A label of an issue. GitHub takes almost any text for one. Here it is letters and digits, with
 * spaces, dots, dashes, underscores and colons between them: a comma would name two labels where
 * boros asks for one, and letters of one alphabet compare the same whatever their case.
 */
const ISSUE_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9 ._:-]*[A-Za-z0-9])?$/;
const MAX_LABEL_CHARS = 50;

/** More people than this asking for work through issues is a team, which needs more than a list. */
const MAX_ISSUE_AUTHORS = 20;

export const MAX_REVIEW_NOTES = 12;
export const MAX_REVIEW_NOTE_CHARS = 300;

export const GateSpecSchema = z
  .strictObject({
    name: GateNameSchema,
    command: z.array(z.string().min(1).max(MAX_COMMAND_PART_CHARS)).min(1).max(MAX_COMMAND_PARTS),
    timeoutMs: z
      .number()
      .int()
      .min(MIN_GATE_TIMEOUT_MS)
      .max(MAX_GATE_TIMEOUT_MS)
      .default(DEFAULT_GATE_TIMEOUT_MS),
    /**
     * Said of a gate that answers the same whenever it is asked about the same work, such as one
     * that tries a change wrong. When it refuses, the refusal counts at once: the policy asks the
     * other gates again, since a test may fail now and then, and asking this one again would only
     * cost its time once more.
     */
    certain: z.boolean().default(false),
  })
  .readonly();
export type GateSpec = z.infer<typeof GateSpecSchema>;

export const ProjectGateSchema = GateSpecSchema.unwrap()
  .extend({ unheld: z.boolean().default(false) })
  .readonly();

const WrongChangesCheckSchema = GateSpecSchema.unwrap().omit({ certain: true });

/** The longest name of an image, with its registry, its tag and its digest. */
const MAX_IMAGE_CHARS = 300;

/** An image as a container runtime names it. It never starts with a dash, which would be read as an option. */
const IMAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/;

/** A user as a container runtime takes it: a name or a number, and a group if it has to be said. */
const CONTAINER_USER = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(?::[A-Za-z0-9_][A-Za-z0-9_.-]*)?$/;
const MAX_USER_CHARS = 60;

/** Less memory than this runs no check of a real project, and more is not a limit on one machine. */
const MIN_CONTAINER_MEMORY_MB = 64;
const MAX_CONTAINER_MEMORY_MB = 1_048_576;

/** A fraction of a processor is a limit, and more processors than this no machine of today has. */
const MIN_CONTAINER_CPUS = 0.1;
const MAX_CONTAINER_CPUS = 1_024;

const CommandSchema = z.array(z.string().min(1).max(MAX_COMMAND_PART_CHARS)).min(1).max(MAX_COMMAND_PARTS);

/**
 * The container that the gates of a project run in. Each gate gets a container of its own, with a
 * copy of the files of the stream as sealing would commit them, no network, and nothing else of the
 * machine. What a gate writes there is thrown away with the container.
 */
export const ContainerSchema = z
  .strictObject({
    /** The image. It has to be on the machine already: boros pulls nothing, so the owner decides what runs. */
    image: z.string().regex(IMAGE_NAME).max(MAX_IMAGE_CHARS),
    /**
     * Who the commands run as inside the container. Left out, it is the user that runs boros, and
     * never the administrator of the container.
     */
    user: z.string().regex(CONTAINER_USER).max(MAX_USER_CHARS).optional(),
    /**
     * Commands that make the copy ready before each gate, such as installing what the project
     * depends on from what the image already holds. They run in the same container as the gate, and
     * inside its time limit.
     */
    prepare: z.array(CommandSchema).max(MAX_GATES).default([]),
    /** The most memory a gate may use, and the most processors. Left out, the machine decides. */
    memoryMb: z.number().int().min(MIN_CONTAINER_MEMORY_MB).max(MAX_CONTAINER_MEMORY_MB).optional(),
    cpus: z.number().min(MIN_CONTAINER_CPUS).max(MAX_CONTAINER_CPUS).optional(),
  })
  .readonly();
export type Container = z.infer<typeof ContainerSchema>;

/**
 * What boros needs to know about a project to work on it.
 * `repository` is the bare repository that boros owns. It never touches anyone's working copy.
 * A key that is not declared here is refused, at the top of the file and in each gate, so a typing
 * mistake is not a setting that does nothing.
 */
export const ProjectConfigSchema = z
  .strictObject({
    id: ProjectIdSchema,
    organization: OrganizationIdSchema,
    repository: z.string().min(1),
    trunk: z.string().regex(BRANCH_NAME).max(MAX_BRANCH_CHARS).default(DEFAULT_TRUNK),
    /**
     * Where the project is kept besides the repository that boros owns, when it is: the address as
     * git takes it, and the branch that is the trunk there, which has the name of the trunk when
     * left out. With it the trunk of boros follows that branch. Boros reads it before a stream
     * starts and before one enters the trunk, and a stream is in the trunk only once that branch
     * holds it. `credentials` is a program that hands git the secret of the address, the way git
     * asks a credential helper. The secret itself is never written here.
     */
    remote: z
      .strictObject({
        url: z.string().regex(REMOTE_ADDRESS).max(MAX_ADDRESS_CHARS),
        branch: z.string().regex(BRANCH_NAME).max(MAX_BRANCH_CHARS).optional(),
        credentials: CommandSchema.optional(),
      })
      .optional(),
    gates: z.array(ProjectGateSchema).max(MAX_GATES).default([]),
    /**
     * Commands that make a workspace ready to work in, such as installing what the project depends
     * on. They run before a run starts and again before every round of gates, so each one must be
     * quick when there is nothing left to do.
     */
    setup: z.array(GateSpecSchema).max(MAX_GATES).default([]),
    /**
     * The files that a program makes and the commands of `setup` make again, such as the lock file
     * of a Node project. When the work of a stream is put on top of the trunk and one of them clashes,
     * boros takes the version of the trunk, or none when the trunk removed it, and leaves no marks
     * in it for an agent to settle line by line: the agent makes it again if its work needs it.
     */
    generated: GeneratedSchema,
    /**
     * When present, the gates run in a container and not in the workspace. The commands of `setup`
     * still make the workspace ready for the agent, and are no part of what the gates run.
     */
    container: ContainerSchema.optional(),
    /**
     * Variables that the commands of the project and the agent get, such as the folder where a
     * package manager keeps its cache. Never a secret: an agent reads them.
     */
    environment: z
      .record(z.string().regex(VARIABLE_NAME), z.string().max(MAX_VARIABLE_CHARS))
      .refine((variables) => Object.keys(variables).length <= MAX_VARIABLES)
      .default({}),
    notices: NoticesSchema.optional(),
    /**
     * Asks for a map of the project to be given to whoever plans a request of it: what the project
     * holds and where, made by a program at the moment of planning, so that the planner reads less
     * to find its way. `builtin` is the map that boros makes by itself, from the files that git
     * tracks. Left out, the planner gets no map and is told what it was told before there was one.
     */
    codeMap: z.enum(["builtin"]).optional(),
    reviewNotes: z.array(z.string().min(1).max(MAX_REVIEW_NOTE_CHARS)).max(MAX_REVIEW_NOTES).optional(),
    /**
     * The issues of a repository of GitHub as the place where work is asked of this project. An
     * issue is a request only when it carries `label` and was opened by one of `authors`: anyone
     * may write an issue, and only these people ask boros for work. boros reads the issues and
     * answers in them with the secret that the program of `remote.credentials` hands over for
     * github.com, so a project that names no such program cannot name issues.
     */
    issues: z
      .strictObject({
        repository: z.string().regex(GITHUB_REPOSITORY).max(MAX_REPOSITORY_CHARS),
        label: z.string().regex(ISSUE_LABEL).max(MAX_LABEL_CHARS),
        authors: z.array(z.string().regex(GITHUB_LOGIN).max(MAX_LOGIN_CHARS)).min(1).max(MAX_ISSUE_AUTHORS),
        read: ReadIssuesSchema.optional(),
      })
      .optional(),
    /**
     * Checks that run in a repository of GitHub and not on this machine: the ones that its workflows
     * run on every commit they are sent. When a project names them, the work of a stream is taken
     * to the remote after its own gates passed, and has to pass there too. `certain` names the
     * checks that answer the same whenever they are asked about the same work: their refusal counts
     * at once, and a check with a name longer than a gate name holds is named there as boros names
     * it, by its start and a mark. `reruns` is how many times the forge is asked to run again a
     * check that it ended without judging the work, as one that was cancelled: 0 never asks. Like
     * the issues, they need the program of `remote.credentials`.
     */
    checks: z
      .strictObject({
        repository: z.string().regex(GITHUB_REPOSITORY).max(MAX_REPOSITORY_CHARS),
        timeoutMinutes: z
          .number()
          .int()
          .min(MIN_CHECKS_MINUTES)
          .max(MAX_CHECKS_MINUTES)
          .default(DEFAULT_CHECKS_MINUTES),
        startTimeoutMinutes: z
          .number()
          .int()
          .min(MIN_WAIT_FOR_CHECK_TO_START_MINUTES)
          .max(MAX_WAIT_FOR_CHECK_TO_START_MINUTES)
          .default(DEFAULT_WAIT_FOR_CHECK_TO_START_MINUTES),
        reruns: z.number().int().nonnegative().max(MAX_CHECK_RERUNS).default(DEFAULT_CHECK_RERUNS),
        certain: z.array(GateNameSchema).max(MAX_GATES).default([]),
        everyStep: z.boolean().default(false),
        wrongChanges: WrongChangesCheckSchema.optional(),
      })
      .optional(),
    /**
     * Asks for a pull request for each stream, in a repository of GitHub: a record, where the
     * project is read, of what entered the trunk and why. It is no gate and nobody approves it: the
     * gates, the checks and the review judged the change before, and no stream waits for it. What
     * it says is read by whoever reads that repository. Like the issues, it needs the program of
     * `remote.credentials`.
     */
    pullRequests: z
      .strictObject({ repository: z.string().regex(GITHUB_REPOSITORY).max(MAX_REPOSITORY_CHARS) })
      .optional(),
    improve: ImproveSchema.optional(),
    selfUpdate: z.boolean().optional(),
  })
  .refine((project) => project.checks === undefined || project.remote?.credentials !== undefined, {
    message:
      "A project with checks at its remote names the program that hands over its secret, in remote.credentials.",
    path: ["checks"],
  })
  .refine((project) => project.issues === undefined || project.remote?.credentials !== undefined, {
    message:
      "A project that takes issues names the program that hands over its secret, in remote.credentials.",
    path: ["issues"],
  })
  .refine((project) => project.pullRequests === undefined || project.remote?.credentials !== undefined, {
    message:
      "A project that records its changes in pull requests names the program that hands over its secret, in remote.credentials.",
    path: ["pullRequests"],
  })
  .refine(({ improve, checks }) => improve?.weekly?.checks === undefined || checks !== undefined, {
    message:
      "A weekly reading that names checks asks the forge about them, so the project says where they run, in checks.",
    path: ["improve", "weekly", "checks"],
  })
  .refine(({ container, gates }) => container === undefined || !gates.some((gate) => gate.unheld), {
    message:
      "An unheld gate runs on this machine with nothing holding it, so a project whose gates run in a container has none: leave out the container, or `unheld`.",
    path: ["gates"],
  })
  .transform(takeMarksOffGeneratedPaths)
  .readonly();
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

export interface ProjectDirectory {
  find(id: ProjectId): ProjectConfig | undefined;
  all(): readonly ProjectConfig[];
}
