import type { Card, Project } from "@boros/shared";
import { type CiVerdict, classify } from "../ci/classify";
import { Git } from "../git";
import type { Heart } from "../heart";
import { mainRemote } from "../heart/main-health";
import { wakeHeadWith } from "../heart/spend-alarm";
import { sameProblem } from "../pipeline/duplicates";
import { effectiveRisk } from "../scheduler/risk";
import { type DiagnosisDeps, type MainReading, runDiagnosis, testFixDraft } from "./breaker-diagnosis";

/** The diagnoses under way, per heart: one per project at a time. */
const running = new WeakMap<Heart, Set<string>>();

/**
 * Each tick: diagnose every open breaker whose diagnosis is due (FIX-249), in the background so the tick never waits
 * on GitHub or git. A failing diagnosis is reported and tried again after the retry delay.
 */
export function diagnoseBreakers(heart: Heart, projects: readonly Project[]): void {
  const busy = running.get(heart) ?? new Set<string>();
  running.set(heart, busy);
  for (const project of projects) {
    if (busy.has(project.slug) || !heart.safety.breakers.dueDiagnosis(project.slug)) continue;
    busy.add(project.slug);
    void runDiagnosis(project.slug, heartDiagnosisDeps(heart, project))
      .then((diagnosis) => {
        if (diagnosis) heart.wake();
      })
      .catch((e: unknown) => heart.problem(e, `diagnosing the circuit breaker of ${project.slug}`))
      .finally(() => busy.delete(project.slug));
  }
}

/** The diagnosis's dependencies, on the heart's main-health watch, backend and head. */
export function heartDiagnosisDeps(heart: Heart, project: Project): DiagnosisDeps {
  const repoOf = (name: string) => {
    const repo = project.repos.find((r) => r.name === name);
    if (!repo) throw new Error(`project ${project.slug} has no repository ${name}`);
    return repo;
  };
  return {
    now: heart.now,
    breakers: heart.safety.breakers,
    retryMinutes: () => heart.d.settings.get().safety.breakers.diagnosisRetryMinutes,
    readMain: (_slug, name) => readMain(heart, project, name),
    openMainIncident: async (slug, name, sha) => {
      const repo = repoOf(name);
      const open = heart.mainHealth.incident(slug, name);
      if (open) return open.fixCard;
      const prev = heart.mainHealth.get(slug, name);
      const lastGreen = prev.phase === "green" ? (prev.sha !== sha ? prev.sha : null) : prev.lastGreen;
      const failure = await heart.mainFailure(project, repo, sha);
      await heart.openIncident(project, repo, heart.mainHealth.openNow(slug, name, sha, lastGreen, failure));
      return heart.mainHealth.incident(slug, name)?.fixCard ?? null;
    },
    fileTestFix: async (slug, finding) => {
      const draft = testFixDraft({
        project: slug,
        repo: finding.repo,
        test: finding.test,
        cards: finding.cards,
        sha: finding.sha,
        files: await repoFiles(heart, repoOf(finding.repo).path),
      });
      const all = await heart.backend.listCards(project);
      const open = all.filter((c) => c.status !== "done" && c.status !== "cancelled");
      const same = open.find((c) =>
        sameProblem({ title: draft.title, path: draft.writeScope[0] ?? finding.repo }, c),
      );
      const facts = `The circuit breaker opened: \`${finding.test}\` failed on ${finding.cards.join(", ")} while main was green at ${finding.sha.slice(0, 12)}.`;
      if (same) {
        await heart.backend
          .comment(project, same, `### Failing on several cards again\n\n${facts}`)
          .catch((e: unknown) => heart.d.log?.warn(`could not comment on ${same.id}: ${String(e)}`));
        return same.id;
      }
      const [id = ""] = heart.cardIds.assign(
        slug,
        all.map((c) => c.id),
        ["FIX-?"],
      );
      const card: Card = { ...draft, id, createdAt: heart.now().toISOString() };
      const created = await heart.backend.createCard(project, {
        ...card,
        risk: effectiveRisk(card, slug, heart.d.settings.get()),
      });
      return created.id;
    },
    wakeHead: (slug, brief) => wakeHeadWith(heart, slug, brief),
  };
}

/**
 * The files of a repository's checkout, from its root: a CI job prints test paths relative to the folder it ran in,
 * and these turn them into paths from the root (FIX-264). Undefined when git cannot list them (the printed path is
 * used as it is).
 */
async function repoFiles(heart: Heart, path: string): Promise<string[] | undefined> {
  const listed = await new Git(path).tryRun("ls-files", "-z");
  if (!listed.ok) {
    heart.d.log?.warn(`could not list the files of ${path}: ${listed.out.slice(0, 200)}`);
    return undefined;
  }
  return listed.out.split("\0").filter((f) => f !== "");
}

/** Main's CI at its current commit: the classifier's verdict, or the check state when CI cannot be inspected. */
async function readMain(heart: Heart, project: Project, name: string): Promise<MainReading> {
  const repo = project.repos.find((r) => r.name === name);
  if (!repo) return { kind: "unread", repo: name, why: "no such repository" };
  try {
    const git = new Git(repo.path, { remoteTimeoutMs: mainRemote.timeoutMs });
    const branch = await git.defaultBranch();
    const remote = await git.tryRun("ls-remote", "origin", `refs/heads/${branch}`);
    const sha = remote.ok ? /^([0-9a-f]{40})\s/.exec(remote.out)?.[1] : undefined;
    if (!sha) return { kind: "unread", repo: name, why: `origin has no ${branch}` };
    const backend = heart.d.backend;
    let verdict: CiVerdict = classify((await backend.inspectCi?.(repo, sha)) ?? null);
    if (verdict.kind === "none" && backend.refChecks) {
      const state = await backend.refChecks(project, name, sha);
      verdict =
        state === "success"
          ? { kind: "success" }
          : state === "pending"
            ? { kind: "pending" }
            : state === "failure"
              ? { kind: "code", failing: [], signature: "main", startedAt: null, named: "jobs" }
              : { kind: "none" };
    }
    return { kind: "read", repo: name, sha, verdict };
  } catch (e) {
    return { kind: "unread", repo: name, why: e instanceof Error ? e.message : String(e) };
  }
}
