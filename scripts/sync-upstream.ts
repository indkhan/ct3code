#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date -- standalone maintainer sync script wraps git and stamps a dated branch name.
// Syncs upstream/main into a fresh sync branch without touching main, tags, or
// history. See docs/operations/06_upstream-sync.md.

import * as NodeChildProcess from "node:child_process";

const UPSTREAM_REMOTE = "upstream";
const UPSTREAM_URL = "https://github.com/pingdotgg/t3code.git";
const UPSTREAM_REPO_PATTERN = /(?:^|[:/])pingdotgg\/t3code(?:\.git)?$/;
const DRY_RUN = process.argv.includes("--dry-run");

interface GitResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

function git(args: ReadonlyArray<string>): GitResult {
  const result = NodeChildProcess.spawnSync("git", args, { encoding: "utf8" });
  if (result.error) throw result.error;
  return {
    status: result.status ?? 1,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function gitOrExit(args: ReadonlyArray<string>): string {
  const result = git(args);
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout);
    process.exit(result.status);
  }
  return result.stdout.trim();
}

function ensureUpstreamRemote(): void {
  const configured = git(["remote", "get-url", UPSTREAM_REMOTE]);
  if (configured.status !== 0) {
    console.log(`Adding ${UPSTREAM_REMOTE} remote (${UPSTREAM_URL}).`);
    gitOrExit(["remote", "add", UPSTREAM_REMOTE, UPSTREAM_URL]);
    return;
  }
  const url = configured.stdout.trim();
  if (!UPSTREAM_REPO_PATTERN.test(url)) {
    console.error(
      `Remote "${UPSTREAM_REMOTE}" points at ${url}; expected pingdotgg/t3code. Fix it before syncing.`,
    );
    process.exit(1);
  }
}

function nextSyncBranch(): string {
  const date = new Date().toISOString().slice(0, 10);
  for (let suffix = 1; ; suffix += 1) {
    const branch = suffix === 1 ? `sync/upstream-${date}` : `sync/upstream-${date}-${suffix}`;
    const local = git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
    const remote = git(["show-ref", "--verify", "--quiet", `refs/remotes/origin/${branch}`]);
    if (local.status !== 0 && remote.status !== 0) return branch;
  }
}

if (git(["rev-parse", "--is-inside-work-tree"]).status !== 0) {
  console.error("Run this from a CT3 Code git checkout.");
  process.exit(1);
}
if (git(["rev-parse", "--verify", "refs/heads/main"]).status !== 0) {
  console.error("The main branch does not exist locally.");
  process.exit(1);
}
if (git(["rev-parse", "--verify", "MERGE_HEAD"]).status === 0) {
  console.error("A merge is already in progress; finish or abort it before syncing upstream.");
  process.exit(1);
}
if (!DRY_RUN && gitOrExit(["status", "--porcelain"]) !== "") {
  console.error("Working tree is not clean; commit or stash changes before syncing upstream.");
  process.exit(1);
}

ensureUpstreamRemote();
console.log("Fetching upstream/main without upstream tags...");
const fetched = git([
  "fetch",
  UPSTREAM_REMOTE,
  "+refs/heads/main:refs/remotes/upstream/main",
  "--no-tags",
]);
if (fetched.status !== 0) {
  process.stderr.write(fetched.stderr || fetched.stdout);
  process.exit(fetched.status);
}

const pending = Number(gitOrExit(["rev-list", "--count", "main..upstream/main"]));
if (pending === 0) {
  console.log("main already contains upstream/main; nothing to sync.");
  process.exit(0);
}
console.log(`${pending} upstream commit(s) are not in main.`);
if (DRY_RUN) {
  console.log("Dry run: no branch or merge created.");
  process.exit(0);
}

const branch = nextSyncBranch();
gitOrExit(["switch", "-c", branch, "main"]);
console.log(`Created ${branch} from main; merging upstream/main...`);

const merge = git(["merge", "--no-ff", "--no-edit", "upstream/main"]);
if (merge.stdout) process.stdout.write(merge.stdout);
if (merge.stderr) process.stderr.write(merge.stderr);

if (merge.status !== 0) {
  const conflicts = git(["diff", "--name-only", "--diff-filter=U"]).stdout.trim();
  console.error("\nMerge stopped with conflicts. main is untouched.");
  if (conflicts) console.error(`Conflicted files:\n${conflicts}`);
  console.error(
    `Resolve conflicts on ${branch} while keeping CT3 Code customizations, then stage them and run git commit. Do not reset, rebase, or force-push.`,
  );
  process.exit(merge.status);
}

console.log(`Merged upstream/main into ${branch}; main is untouched.`);
console.log("Review the diff and run vp run check:changed before pushing:");
console.log(`  git push -u origin ${branch}`);
console.log(
  `  gh pr create --base main --head ${branch} --title "chore: sync upstream main" --body "Merges pingdotgg/t3code main into CT3 Code."`,
);
