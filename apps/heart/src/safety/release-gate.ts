import type { ReleaseHost } from "../release/host";
import { assertRemoteWrite } from "./gate";

/**
 * The release host behind the remote write gate (HEART-36): every write a release makes on GitHub (its pull request,
 * merge, tag, GitHub release and their undoing) is refused while the global kill switch is engaged, also for a release
 * that was already waiting for its CI when the switch was engaged. Reads go through.
 */
export function gatedReleaseHost(host: ReleaseHost): ReleaseHost {
  const gated: ReleaseHost = {
    checks: (repo, ref) => host.checks(repo, ref),
    pullRequestState: (repo, number) => host.pullRequestState(repo, number),
    mergeCommit: (repo, number) => host.mergeCommit(repo, number),
    tagCommit: (repo, tag) => host.tagCommit(repo, tag),
    hasRelease: (repo, tag) => host.hasRelease(repo, tag),
    openPullRequest: async (repo, head, base, title, body) => {
      assertRemoteWrite("openPullRequest");
      return host.openPullRequest(repo, head, base, title, body);
    },
    closePullRequest: async (repo, number, comment) => {
      assertRemoteWrite("closePullRequest");
      return host.closePullRequest(repo, number, comment);
    },
    merge: async (repo, number, title) => {
      assertRemoteWrite("merge");
      return host.merge(repo, number, title);
    },
    createTag: async (repo, tag, sha) => {
      assertRemoteWrite("createTag");
      return host.createTag(repo, tag, sha);
    },
    createRelease: async (repo, tag, notes, kind) => {
      assertRemoteWrite("createRelease");
      return host.createRelease(repo, tag, notes, kind);
    },
  };
  const { deleteRelease, deleteTag } = host;
  if (deleteRelease)
    gated.deleteRelease = async (repo, tag) => {
      assertRemoteWrite("deleteRelease");
      return deleteRelease.call(host, repo, tag);
    };
  if (deleteTag)
    gated.deleteTag = async (repo, tag) => {
      assertRemoteWrite("deleteTag");
      return deleteTag.call(host, repo, tag);
    };
  return gated;
}
