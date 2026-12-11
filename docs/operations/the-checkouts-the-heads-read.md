# The checkouts the heads read

A head runs in the project's own checkout (read-only), so before every head turn the heart brings that checkout to
origin's default branch: it fetches and runs `git merge --ff-only`. A project's head does this for its project's
repositories, the global head for every project's.

The heart moves the checkout instead of giving the head a worktree of its own at `origin/<default>`: the head keeps the
paths it already knows and sees the user's local files, and there is no second copy per repository to create, refresh
and clean up. The price is that a checkout the heart may not move stays behind, which the head is then told.

The heart only moves a checkout that is on the default branch and clean (no changed or untracked files). It never
switches branches, never overwrites a file (ignored files included) and never runs the repository's git hooks. A
checkout it cannot move is left as it is, and the head's facts say why and how far behind origin it is. The head is
told once per chat, and again only when the reason changes or the checkout gets stuck again after having been current.
A fetch that fails or takes more than 30 seconds is told the same way, and the turn goes on; offline, nothing is
fetched.
