# Upstream Sync

CT3 Code tracks [pingdotgg/t3code](https://github.com/pingdotgg/t3code) through a normal git merge so upstream fixes keep arriving without rewriting CT3 Code history or dropping fork-specific work.

## Remotes

```sh
git remote -v
# origin    https://github.com/indkhan/ct3code.git
# upstream  https://github.com/pingdotgg/t3code.git
```

If `upstream` is missing, add it:

```sh
git remote add upstream https://github.com/pingdotgg/t3code.git
```

## Sync workflow

From a clean checkout of `main`:

```sh
vp run sync:upstream --dry-run   # fetch upstream/main and report pending commits
vp run sync:upstream
```

The script:

1. Fetches only `pingdotgg/t3code` `main`, with `--no-tags`. Upstream stable tags can share names with CT3 Code release tags (for example `v0.1.17`), so upstream tags are deliberately never fetched or pushed.
2. Creates a fresh `sync/upstream-YYYY-MM-DD` branch from local `main` and merges `upstream/main` into it with `--no-ff`. Local `main` stays untouched.
3. Leaves any conflicts in the working tree and stops. Nothing is rebased, reset, or force-pushed.

Resolve conflicts on the sync branch by keeping CT3 Code behavior, especially:

- CT3 Code branding, product names, icons, website, and documentation.
- Native cloud providers (Claude Code Cloud, Codex Cloud, Antigravity Cloud) and their client/server contracts.
- Workflows and release gates pinned to `indkhan/ct3code`, including Pages base path `/ct3code` and release/update feed URLs.
- `LICENSE`, `TRADEMARK.md`, and the unofficial-fork attribution.

Then stage the resolved files, run `git commit`, review the merged result (`git diff --stat main...HEAD`), and run `vp run check:changed` plus any focused tests for conflict areas. Open a PR from the sync branch into `main`; do not push upstream branches or upstream tags to `origin`.
