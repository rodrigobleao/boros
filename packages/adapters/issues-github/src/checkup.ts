import {
  type Examinable,
  type Finding,
  type Installed,
  type ProjectConfig,
  saidBy,
} from "@boros/application";
import { z } from "zod";
import { CALL_TIMEOUT_MS, CREDENTIAL_TIMEOUT_MS, GITHUB_API } from "./constants.ts";
import { headersOf, type Reach } from "./shared/rest.ts";
import { tokenFrom } from "./shared/token.ts";

/** The status of an answer that holds what was asked for. */
const ANSWERED = 200;

/**
 * The header in which GitHub says the scopes of the token it was called with. It sends one to a
 * token of the older kind and to a sign-in of an app, and none to a token whose rights are set
 * repository by repository, or to an installation of an app.
 */
const SCOPES_HEADER = "x-oauth-scopes";

/** The scopes that let a token write to a repository: any one, or only the public ones. */
const WRITING_SCOPES = ["repo", "public_repo"];

/** What GitHub says of a repository to whoever asks with a secret: what the account of the secret may do there. */
const RepositorySchema = z.object({
  permissions: z.object({ triage: z.boolean().optional(), push: z.boolean().optional() }).optional(),
});

/** One thing that a project asks of GitHub: what it is called, where, how reading it is tried, and what it needs. */
type Asked = {
  readonly word: string;
  readonly repository: string;
  /** A call that reads one entry of it, and changes nothing. */
  readonly reading: string;
  /** Whether boros writes it through the API, which the scopes of a token have to allow. */
  readonly written: boolean;
  /** Whether closing an issue is all that it asks of the account, or pushing a branch. */
  readonly role: "triage" | "push";
};

/** What a project asks of GitHub, in the order it is always told in. */
function askedBy(project: ProjectConfig): Asked[] {
  const { issues, checks, pullRequests } = project;
  const one = (word: string, repository: string, reading: string, written: boolean, role: Asked["role"]) => ({
    word,
    repository,
    reading: `/repos/${repository}/${reading}?per_page=1`,
    written,
    role,
  });
  return [
    ...(issues ? [one("issues", issues.repository, "issues", true, "triage")] : []),
    ...(checks ? [one("checks", checks.repository, "commits/HEAD/check-runs", false, "push")] : []),
    ...(pullRequests ? [one("pull requests", pullRequests.repository, "pulls", true, "push")] : []),
  ];
}

type UnusableBody = { readonly kind: "not-json" } | { readonly kind: "broken-off" };

type BodyOfAnswer = { readonly kind: "json"; readonly json: unknown } | UnusableBody;

type Answer = { readonly status: number; readonly scopes: string | null; readonly body: BodyOfAnswer };

async function readBodyAsJson(response: Response): Promise<BodyOfAnswer> {
  try {
    return { kind: "json", json: await response.json() };
  } catch (failure) {
    return { kind: failure instanceof SyntaxError ? "not-json" : "broken-off" };
  }
}

async function fetchApiAnswerForCheckup(reach: Reach, path: string): Promise<Answer | undefined> {
  const response = await fetch(`${reach.api}${path}`, {
    headers: headersOf(reach),
    redirect: "error",
    signal: AbortSignal.timeout(reach.timeoutMs),
  }).catch(() => undefined);
  if (response === undefined) return undefined;
  const body = await readBodyAsJson(response);
  return { status: response.status, scopes: response.headers.get(SCOPES_HEADER), body };
}

/** What is wrong with one thing that a project asks of GitHub, or whether GitHub told that the secret may write it. */
type Judged =
  | { readonly wrong: string; readonly advice: string }
  | { readonly wrong?: undefined; readonly told: boolean };

/** What is said when a reading got no answer at all. Why is not repeated: only that, and what to check. */
const UNANSWERED: Judged = {
  wrong: "GitHub gave no answer when it was read with the secret of the project.",
  advice: "Check that this machine reaches GitHub, and run the check again.",
};

function judgeUnusableBody({ kind }: UnusableBody, asked: string): Judged {
  switch (kind) {
    case "broken-off":
      return UNANSWERED;
    case "not-json":
      return {
        wrong: `GitHub answered with something that is not JSON when asked ${asked}.`,
        advice:
          "Check that no proxy and no sign-in page of the network answers this machine in the place of GitHub, and run the check again.",
      };
  }
}

/**
 * Looks at one thing that a project asks of GitHub, by reading only: the repository answers with
 * the secret, the thing can be read, and what GitHub tells of the rights of the secret allows
 * what boros will write. Nothing is written to find out.
 */
async function judge(reach: Reach, asked: Asked): Promise<Judged> {
  const { word, repository } = asked;
  const there = await fetchApiAnswerForCheckup(reach, `/repos/${repository}`);
  if (there === undefined) return UNANSWERED;
  if (there.status !== ANSWERED) {
    return {
      wrong: `GitHub answered ${there.status} when asked for the repository ${repository} with the secret of the project.`,
      advice:
        "Check the name of the repository in the project file, and that the token which the program of `remote.credentials` hands over still works and may read that repository.",
    };
  }
  if (there.body.kind !== "json")
    return judgeUnusableBody(there.body, `for the repository ${repository} with the secret of the project`);
  const readable = await fetchApiAnswerForCheckup(reach, asked.reading);
  if (readable === undefined) return UNANSWERED;
  if (readable.status !== ANSWERED) {
    return {
      wrong: `GitHub answered ${readable.status} when asked to read the ${word} of ${repository}.`,
      advice: `Give the token the right to read the ${word} of that repository.`,
    };
  }
  if (readable.body.kind !== "json")
    return judgeUnusableBody(readable.body, `to read the ${word} of ${repository}`);
  const scopes = there.scopes?.split(",").map((scope) => scope.trim());
  if (asked.written && scopes !== undefined && !WRITING_SCOPES.some((scope) => scopes.includes(scope))) {
    return {
      wrong: `The secret is a token whose scopes do not let it write to a repository, and boros writes the ${word} of ${repository}.`,
      advice:
        "Make a token with the scope `repo`, or `public_repo` when the repository is public, and let the program of `remote.credentials` hand it over.",
    };
  }
  const role = RepositorySchema.safeParse(there.body.json).data?.permissions;
  if (role !== undefined && role.push !== true && !(asked.role === "triage" && role.triage === true)) {
    return {
      wrong: `The account of the secret may not ${asked.role === "push" ? "push to" : "triage"} ${repository}, which the ${word} of the project need.`,
      advice:
        "Give that account the role Write in the repository. The role Triage is enough for a project that names issues only.",
    };
  }
  return { told: scopes !== undefined && role !== undefined };
}

/** What is said last of a secret that reads everything: whether GitHub told that it may write, too. */
const MAY_WRITE =
  "The scopes of the token and the role of its account let boros write what the project asks.";
const ONLY_READS =
  "boros reads there, and what it sends, it sends with git. It also asks GitHub to run again a check that was not judged: whether the token may is known the first time it asks.";
const NOT_TOLD =
  "GitHub does not tell what a token of this kind may write: that is known the first time boros writes there.";

export type GitHubCheckupOptions = {
  /** Where the API of GitHub is. A test names a server of its own. */
  readonly api?: string;
  /** How long GitHub may take to answer one call, and the credential program to hand over the secret. */
  readonly timeoutMs?: number;
  readonly credentialTimeoutMs?: number;
  /** The variables of the machine, of which the credential program gets two. */
  readonly machine?: Readonly<Record<string, string | undefined>>;
};

/**
 * GitHub as a project asks for it: its issues, its checks, its pull requests. The credential
 * program of the project is asked for the secret, which is said nowhere, and GitHub is read with
 * it: every call is a reading, so nothing is opened, commented or closed to find out what the
 * secret may do. What GitHub does not tell without that is said as not known.
 */
export class GitHubCheckup implements Examinable {
  readonly about = "GitHub";
  private readonly ways: Required<GitHubCheckupOptions>;

  constructor({
    api = GITHUB_API,
    timeoutMs = CALL_TIMEOUT_MS,
    credentialTimeoutMs = CREDENTIAL_TIMEOUT_MS,
    machine = process.env,
  }: GitHubCheckupOptions = {}) {
    this.ways = { api, timeoutMs, credentialTimeoutMs, machine };
  }

  examine({ projects }: Installed): Promise<Finding[]> {
    return Promise.all(projects.map((project) => this.of(project)));
  }

  private async of(project: ProjectConfig): Promise<Finding> {
    const about = { name: this.about, project: project.id };
    const asked = askedBy(project);
    if (asked.length === 0) {
      const seen = "The project names no issues, no checks and no pull requests of GitHub.";
      return { ...about, status: "absent", seen };
    }
    const { api, timeoutMs, credentialTimeoutMs, machine } = this.ways;
    let token: string;
    try {
      token = await tokenFrom(project.remote?.credentials ?? [], { machine, timeoutMs: credentialTimeoutMs });
    } catch (failure) {
      return {
        ...about,
        status: "wrong",
        seen: "The credential program of the project handed over no secret for github.com.",
        // One of two sentences of this adapter, which never repeat what the program printed.
        said: saidBy(failure),
        advice:
          "Run the program of `remote.credentials` by hand with the word `get` after its own, and give it the lines `protocol=https` and `host=github.com` and an empty line: it has to print a line that starts with `password=`.",
      };
    }
    let told = true;
    for (const each of asked) {
      const judged = await judge({ api, token, timeoutMs }, each);
      if (judged.wrong !== undefined)
        return { ...about, status: "wrong", seen: judged.wrong, advice: judged.advice };
      // What boros only reads has nothing to be told of.
      told = told && (judged.told || !each.written);
    }
    const read = asked.map((each) => `the ${each.word} of ${each.repository}`).join(", ");
    const writing = asked.some((each) => each.written) ? (told ? MAY_WRITE : NOT_TOLD) : ONLY_READS;
    const seen = `GitHub takes the secret of the project, and ${read} can be read. ${writing}`;
    return { ...about, status: "ok", seen };
  }
}
