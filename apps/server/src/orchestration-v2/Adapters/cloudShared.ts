import type {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderCapabilities,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { createModelCapabilities } from "@t3tools/shared/model";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { CLAUDE_EFFORT_LEVELS } from "../../provider/ClaudeModelCatalog.ts";
import { parseNameStatus, type CloudPushedFiles } from "./cloudTurnItems.ts";

export const CODEX_CLOUD_DRIVER_KIND = ProviderDriverKind.make("codex-cloud");
export const CODEX_CLOUD_PARENT_DRIVER = ProviderDriverKind.make("codex");

export const CLAUDE_CLOUD_DRIVER_KIND = ProviderDriverKind.make("claude-cloud");
export const CLAUDE_CLOUD_PARENT_DRIVER = ProviderDriverKind.make("claudeAgent");

export const ANTIGRAVITY_CLOUD_DRIVER_KIND = ProviderDriverKind.make("antigravity-cloud");
export const ANTIGRAVITY_CLOUD_PARENT_DRIVER = ProviderDriverKind.make("antigravity");

export const CodexCloudProviderCapabilitiesV2 = {
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: false,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: false,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: false,
    canRollbackThread: false,
    canForkThread: false,
    canForkFromTurn: false,
    canForkWhileSourceRunning: false,
    canForkFromSubagentThread: false,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: false,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsNativeResume: true,
    supportsActiveSteering: false,
    activeSteeringDuringCompaction: false,
    supportsSteeringByInterruptRestart: false,
    supportsQueuedMessages: true,
    terminalStatusQuality: "weak",
  },
  streaming: {
    streamsAssistantText: false,
    streamsReasoning: false,
    streamsToolOutput: false,
    streamsPlanText: false,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: false,
    emitsToolStarted: false,
    emitsToolCompleted: false,
    emitsToolOutput: false,
    supportsMcpTools: false,
    supportsDynamicToolCallbacks: false,
  },
  approvals: {
    supportsCommandApproval: false,
    supportsFileReadApproval: false,
    supportsFileChangeApproval: false,
    supportsApplyPatchApproval: false,
    approvalsHaveNativeRequestIds: false,
    approvalCallbacksAreLiveOnly: false,
    approvalsCanOriginateFromSubagents: false,
  },
  planning: {
    emitsPlanUpdated: false,
    emitsTodoList: false,
    emitsProposedPlan: false,
    supportsStructuredQuestions: false,
    planDeltasHaveItemIds: false,
  },
  subagents: {
    supportsSubagents: false,
    exposesSubagentThreadIds: false,
    emitsSubagentLifecycle: false,
    canWaitForSubagents: false,
    canCloseSubagents: false,
    canForkSubagentThread: false,
  },
  context: {
    acceptsSystemContext: false,
    acceptsDeveloperContext: false,
    acceptsSyntheticUserContext: true,
    canGenerateSummaries: false,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
    maxRecommendedHandoffChars: 12_000,
  },
  checkpointing: {
    appCanCheckpointFilesystem: false,
    supportsNestedCheckpointScopes: false,
    providerCanRollbackConversation: false,
    providerRollbackReturnsSnapshot: false,
    providerCanReadConversationSnapshot: false,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "weak",
    nativeItemIds: "strong",
    nativeRequestIds: "none",
  },
  runtimePolicy: {
    enforcement: "client-boundary",
  },
  executionLocation: "provider-cloud",
  parentDriver: CODEX_CLOUD_PARENT_DRIVER,
} satisfies OrchestrationV2ProviderCapabilities;

export const ClaudeCloudProviderCapabilitiesV2 = {
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: false,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: false,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: false,
    canRollbackThread: false,
    canForkThread: false,
    canForkFromTurn: false,
    canForkWhileSourceRunning: false,
    canForkFromSubagentThread: false,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: false,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsNativeResume: true,
    supportsActiveSteering: true,
    activeSteeringDuringCompaction: false,
    supportsSteeringByInterruptRestart: false,
    supportsQueuedMessages: true,
    terminalStatusQuality: "weak",
  },
  streaming: {
    streamsAssistantText: false,
    streamsReasoning: false,
    streamsToolOutput: false,
    streamsPlanText: false,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: false,
    emitsToolStarted: true,
    emitsToolCompleted: true,
    emitsToolOutput: true,
    supportsMcpTools: false,
    supportsDynamicToolCallbacks: false,
  },
  approvals: {
    supportsCommandApproval: false,
    supportsFileReadApproval: false,
    supportsFileChangeApproval: false,
    supportsApplyPatchApproval: false,
    approvalsHaveNativeRequestIds: false,
    approvalCallbacksAreLiveOnly: false,
    approvalsCanOriginateFromSubagents: false,
  },
  planning: {
    emitsPlanUpdated: false,
    emitsTodoList: false,
    emitsProposedPlan: false,
    supportsStructuredQuestions: false,
    planDeltasHaveItemIds: false,
  },
  subagents: {
    supportsSubagents: false,
    exposesSubagentThreadIds: false,
    emitsSubagentLifecycle: false,
    canWaitForSubagents: false,
    canCloseSubagents: false,
    canForkSubagentThread: false,
  },
  context: {
    acceptsSystemContext: false,
    acceptsDeveloperContext: false,
    acceptsSyntheticUserContext: true,
    canGenerateSummaries: false,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
    // `claude --cloud` takes the prompt as an argument, and Windows caps a command line at 32K.
    maxRecommendedHandoffChars: 12_000,
  },
  checkpointing: {
    appCanCheckpointFilesystem: false,
    supportsNestedCheckpointScopes: false,
    providerCanRollbackConversation: false,
    providerRollbackReturnsSnapshot: false,
    providerCanReadConversationSnapshot: false,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "weak",
    nativeItemIds: "strong",
    nativeRequestIds: "none",
  },
  runtimePolicy: {
    enforcement: "client-boundary",
  },
  executionLocation: "provider-cloud",
  parentDriver: CLAUDE_CLOUD_PARENT_DRIVER,
} satisfies OrchestrationV2ProviderCapabilities;

export const AntigravityCloudProviderCapabilitiesV2 = {
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: false,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: false,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: false,
    canRollbackThread: false,
    canForkThread: false,
    canForkFromTurn: false,
    canForkWhileSourceRunning: false,
    canForkFromSubagentThread: false,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: false,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    // Escape in the live terminal cancels the current remote response.
    supportsInterrupt: true,
    supportsNativeResume: true,
    supportsActiveSteering: true,
    activeSteeringDuringCompaction: false,
    supportsSteeringByInterruptRestart: false,
    supportsQueuedMessages: true,
    terminalStatusQuality: "weak",
  },
  streaming: {
    streamsAssistantText: false,
    streamsReasoning: false,
    streamsToolOutput: false,
    streamsPlanText: false,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: false,
    emitsToolStarted: false,
    emitsToolCompleted: false,
    emitsToolOutput: false,
    supportsMcpTools: false,
    supportsDynamicToolCallbacks: false,
  },
  approvals: {
    supportsCommandApproval: false,
    supportsFileReadApproval: false,
    supportsFileChangeApproval: false,
    supportsApplyPatchApproval: false,
    approvalsHaveNativeRequestIds: false,
    approvalCallbacksAreLiveOnly: false,
    approvalsCanOriginateFromSubagents: false,
  },
  planning: {
    emitsPlanUpdated: false,
    emitsTodoList: false,
    emitsProposedPlan: false,
    supportsStructuredQuestions: false,
    planDeltasHaveItemIds: false,
  },
  subagents: {
    supportsSubagents: false,
    exposesSubagentThreadIds: false,
    emitsSubagentLifecycle: false,
    canWaitForSubagents: false,
    canCloseSubagents: false,
    canForkSubagentThread: false,
  },
  context: {
    acceptsSystemContext: false,
    acceptsDeveloperContext: false,
    acceptsSyntheticUserContext: true,
    canGenerateSummaries: false,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
    maxRecommendedHandoffChars: 12_000,
  },
  checkpointing: {
    appCanCheckpointFilesystem: false,
    supportsNestedCheckpointScopes: false,
    providerCanRollbackConversation: false,
    providerRollbackReturnsSnapshot: false,
    providerCanReadConversationSnapshot: false,
  },
  identity: {
    nativeThreadIds: "weak",
    nativeTurnIds: "weak",
    nativeItemIds: "strong",
    nativeRequestIds: "none",
  },
  runtimePolicy: {
    enforcement: "client-boundary",
  },
  executionLocation: "provider-cloud",
  parentDriver: ANTIGRAVITY_CLOUD_PARENT_DRIVER,
} satisfies OrchestrationV2ProviderCapabilities;

export const filterCodexCloudModels = (
  models: ReadonlyArray<ServerProviderModel>,
): ReadonlyArray<ServerProviderModel> => models.map((model) => ({ ...model, capabilities: null }));

export const filterClaudeCloudModels = (
  models: ReadonlyArray<ServerProviderModel>,
): ReadonlyArray<ServerProviderModel> =>
  models.map((model) => ({
    ...model,
    capabilities: createModelCapabilities({
      optionDescriptors: (model.capabilities?.optionDescriptors ?? []).flatMap((descriptor) =>
        descriptor.id === "effort" && descriptor.type === "select"
          ? [
              {
                ...descriptor,
                options: descriptor.options.filter(
                  (option) =>
                    option.id === "default" ||
                    CLAUDE_EFFORT_LEVELS.some((level) => level === option.id),
                ),
              },
            ]
          : [],
      ),
    }),
  }));

export const filterAntigravityCloudModels = (
  models: ReadonlyArray<ServerProviderModel>,
): ReadonlyArray<ServerProviderModel> =>
  models.map((model) => ({
    ...model,
    supportsTextGeneration: false,
  }));

// CSI, OSC and single-character escapes, plus carriage returns PTY output leaves behind.
const ANSI_PATTERN =
  /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]|\r/g;

export function stripAnsiCodes(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

/** `git ls-remote` output as ref -> sha. Keys keep their `refs/heads/` prefix. */
export function parseLsRemoteRefs(output: string): ReadonlyMap<string, string> {
  const refs = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const tab = trimmed.indexOf("\t");
    if (tab <= 0) continue;
    const sha = trimmed.slice(0, tab).trim();
    const ref = trimmed.slice(tab + 1).trim();
    if (sha.length > 0 && ref.length > 0) refs.set(ref, sha);
  }
  return refs;
}

export function cloudAdvancedRef(input: {
  readonly baseline: ReadonlyMap<string, string>;
  readonly next: ReadonlyMap<string, string>;
  readonly branch: string;
}): string | undefined {
  const watched = `refs/heads/${input.branch}`;
  const nextSha = input.next.get(watched);
  const previous = input.baseline.get(watched);
  return previous && nextSha && previous !== nextSha ? watched : undefined;
}

export function cloudBranchAdvanced(input: Parameters<typeof cloudAdvancedRef>[0]): boolean {
  return cloudAdvancedRef(input) !== undefined;
}

/**
 * A cloud turn that starts while its thread still reads `running` with a task id is a server
 * restart picking an in-flight task back up: the prompt already reached the cloud, so the adapter
 * only watches. Every normal turn ends by moving the status off `running`.
 */
export function isCloudReattachTurn(
  appThread: Pick<OrchestrationV2AppThread, "providerCloud">,
  runId?: string,
) {
  const cloud = appThread.providerCloud;
  return (
    cloud?.status === "running" &&
    (!cloud.runId || cloud.runId === runId) &&
    cloud.taskId !== null &&
    cloud.taskId !== undefined
  );
}

/** The thread's cloud task, unless another vendor's cloud started it before a provider switch. */
export function ownCloudTaskId(
  appThread: Pick<OrchestrationV2AppThread, "providerCloud">,
  driver: ProviderDriverKind,
): string | undefined {
  const cloud = appThread.providerCloud;
  return cloud?.providerDriver === driver ? (cloud.taskId ?? undefined) : undefined;
}

/**
 * Whether the session must check out the thread's branch before this turn: it is new, or the
 * thread's code moved on in another vendor's cloud since this session last worked on it.
 */
export function needsCloudCheckout(
  appThread: Pick<OrchestrationV2AppThread, "providerCloud">,
  driver: ProviderDriverKind,
): boolean {
  return ownCloudTaskId(appThread, driver) === undefined;
}

const CLOUD_SESSION_LOST_PATTERN =
  /\b(?:no conversation found|invalid session|(?:session|thread|conversation|task)\b[^\n]{0,60}\b(?:not found|does not exist|expired)|no such (?:session|thread|conversation|task))\b/iu;

/** Whether a cloud CLI failure reports that the remote session or conversation no longer exists. */
export function isCloudSessionLostErrorMessage(message: string): boolean {
  return CLOUD_SESSION_LOST_PATTERN.test(message);
}

export interface CloudBranchSummary {
  readonly head?: string;
  readonly branch: string;
  readonly commits: ReadonlyArray<{ readonly sha: string; readonly subject: string }>;
  readonly diffStat: string;
  readonly files: CloudPushedFiles;
}

const MAX_SUMMARY_COMMITS = 10;
const MAX_SUMMARY_STAT_LINES = 25;
const MAX_CLOUD_PATCH_CHARS = 200_000;
const DEFAULT_CLOUD_GIT_TIMEOUT = Duration.seconds(60);
const DEFAULT_CLOUD_GIT_MAX_OUTPUT_CHARS = 2 * 1024 * 1024;

/** What a cloud agent pushed, as a markdown block for the thread. */
export function formatCloudBranchSummary(summary: CloudBranchSummary): string {
  const count = summary.commits.length;
  const [first] = summary.commits;
  const lines = [
    first === undefined
      ? `Pushed changes to \`${summary.branch}\`.`
      : count === 1
        ? `Pushed "${first.subject}" (\`${first.sha}\`) to \`${summary.branch}\`.`
        : `Pushed ${count} commits to \`${summary.branch}\`:`,
  ];
  if (count > 1) {
    lines.push(
      "",
      ...summary.commits
        .slice(0, MAX_SUMMARY_COMMITS)
        .map((commit) => `- \`${commit.sha}\` ${commit.subject}`),
    );
    if (count > MAX_SUMMARY_COMMITS) lines.push(`- and ${count - MAX_SUMMARY_COMMITS} more`);
  }
  const statLines = summary.diffStat.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (statLines.length > 0) {
    const shown = statLines.slice(0, MAX_SUMMARY_STAT_LINES - 1);
    // The totals line comes last in `git diff --stat`, so keep it when the file list is cut.
    const tail = statLines.at(-1);
    const clipped =
      statLines.length > MAX_SUMMARY_STAT_LINES && tail !== undefined
        ? [...shown, tail]
        : statLines;
    lines.push("", "```text", ...clipped, "```");
  }
  return lines.join("\n");
}

function parseCloudCommitLog(stdout: string): CloudBranchSummary["commits"] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const tab = line.indexOf("\t");
      return tab <= 0
        ? { sha: line.slice(0, 7), subject: line.slice(7).trim() }
        : { sha: line.slice(0, tab), subject: line.slice(tab + 1).trim() };
    });
}

export interface CloudRunGitOptions {
  readonly maxOutputChars?: number;
  readonly timeout?: Duration.Input;
}

/** A git runner that reports failure as a nonzero exit code, never as an error. */
export type CloudRunGit = (
  cwd: string,
  args: ReadonlyArray<string>,
  options?: CloudRunGitOptions,
) => Effect.Effect<{ readonly exitCode: number; readonly stdout: string }, never, Scope.Scope>;

/** The result a git runner reports when git could not run at all. */
export const noGitResult = () => ({ exitCode: -1, stdout: "" });

/**
 * Spawns git with `stderr: "ignore"` (preventing pipe-buffer deadlocks), a bounded timeout,
 * and a hard stdout character cap so large diffs never spike the V8 heap.
 */
export const makeCloudRunGit = (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  env: NodeJS.ProcessEnv,
): CloudRunGit =>
  Effect.fnUntraced(function* (
    gitCwd: string,
    args: ReadonlyArray<string>,
    options?: CloudRunGitOptions,
  ) {
    const maxChars = options?.maxOutputChars ?? DEFAULT_CLOUD_GIT_MAX_OUTPUT_CHARS;
    const timeout = options?.timeout ?? DEFAULT_CLOUD_GIT_TIMEOUT;
    const run = Effect.gen(function* () {
      const spawnCommand = yield* resolveSpawnCommand("git", args, {
        env,
        extendEnv: true,
      });
      const child = yield* spawner.spawn(
        ChildProcess.make(spawnCommand.command, spawnCommand.args, {
          cwd: gitCwd,
          env,
          extendEnv: true,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "ignore",
          shell: spawnCommand.shell,
        }),
      );
      let overflowed = false;
      let totalChars = 0;
      const chunks: Array<string> = [];
      const [stdout, exitCode] = yield* Effect.all(
        [
          child.stdout.pipe(
            Stream.decodeText(),
            Stream.runForEach((chunk) =>
              Effect.sync(() => {
                if (overflowed) return;
                totalChars += chunk.length;
                if (totalChars > maxChars) {
                  overflowed = true;
                  chunks.length = 0;
                  return;
                }
                chunks.push(chunk);
              }),
            ),
            Effect.map(() => (overflowed ? "" : chunks.join(""))),
          ),
          child.exitCode,
        ],
        { concurrency: 2 },
      );
      return { exitCode: overflowed ? -2 : Number(exitCode), stdout };
    });
    return yield* Effect.timeoutOption(run, timeout).pipe(
      Effect.map(Option.getOrElse(noGitResult)),
      Effect.catchCause(() => Effect.succeed(noGitResult())),
    );
  });

/**
 * Fetches the ref a cloud turn pushed and reads its new commits and diffstat. The base is the
 * watched branch's SHA when the turn began. FETCH_HEAD is shared by concurrent cloud tasks.
 */
export const gatherCloudBranchSummary = Effect.fnUntraced(function* (
  runGit: CloudRunGit,
  input: {
    readonly cwd: string;
    readonly branch: string;
    readonly baseline: ReadonlyMap<string, string>;
    readonly next: ReadonlyMap<string, string>;
  },
) {
  const ref = cloudAdvancedRef(input);
  if (ref === undefined) return null;
  const branch = ref.replace(/^refs\/heads\//, "");
  const base = input.baseline.get(`refs/heads/${input.branch}`);
  const head = input.next.get(ref);
  if (!head || !base) return null;
  const fetched = yield* runGit(input.cwd, ["fetch", "--no-write-fetch-head", "origin", ref]);
  if (fetched.exitCode !== 0) return null;
  const ancestry = yield* runGit(input.cwd, ["merge-base", "--is-ancestor", base, head]);
  if (ancestry.exitCode !== 0) return null;
  const log = yield* runGit(input.cwd, [
    "log",
    "--format=%h%x09%s",
    "-n",
    "30",
    `${base}..${head}`,
  ]);
  if (log.exitCode !== 0) return null;
  const [stat, names, patch] = yield* Effect.all(
    [
      runGit(input.cwd, ["diff", "--stat", "--no-color", base, head]),
      runGit(input.cwd, ["diff", "--name-status", "-z", "-M", base, head]),
      runGit(input.cwd, ["diff", "--no-color", "--no-ext-diff", "-M", base, head], {
        maxOutputChars: MAX_CLOUD_PATCH_CHARS,
      }),
    ],
    { concurrency: "unbounded" },
  );
  return {
    branch,
    head,
    commits: parseCloudCommitLog(log.stdout),
    diffStat: stat.exitCode === 0 ? stat.stdout.trim() : "",
    files: {
      changes: names.exitCode === 0 ? parseNameStatus(names.stdout) : [],
      // A cut patch would show wrong line counts, so a very large one lists its files only.
      diff:
        patch.exitCode === 0 && patch.stdout.length <= MAX_CLOUD_PATCH_CHARS ? patch.stdout : "",
    },
  } satisfies CloudBranchSummary;
});

/**
 * Baseline for a turn picked up after a restart: the watched branch compares against what this
 * machine last saw of origin, so a push made while the server was down still completes the turn.
 */
export const cloudReattachBaseline = Effect.fnUntraced(function* (
  runGit: CloudRunGit,
  input: {
    readonly cwd: string;
    readonly branch: string;
    readonly remote: ReadonlyMap<string, string>;
  },
) {
  const tracked = yield* runGit(input.cwd, [
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/remotes/origin/${input.branch}`,
  ]);
  const baseline = new Map(input.remote);
  const sha = tracked.exitCode === 0 ? tracked.stdout.trim() : "";
  if (sha.length > 0) baseline.set(`refs/heads/${input.branch}`, sha);
  return baseline;
});

const PENDING_COMPLETION_TTL_MS = 5 * 60_000;
const MAX_PENDING_COMPLETIONS = 128;

function makeCloudWatchRegistry<Outcome extends "completed" | "interrupted" | "idle">(
  bufferPending: boolean,
) {
  const active = new Map<string, Deferred.Deferred<Outcome>>();
  const pending = new Map<string, number>();

  const prunePending = (now: number) => {
    for (const [key, expiresAt] of pending) {
      if (expiresAt <= now) pending.delete(key);
    }
    while (pending.size > MAX_PENDING_COMPLETIONS) {
      const oldest = pending.keys().next().value;
      if (oldest === undefined) break;
      pending.delete(oldest);
    }
  };

  return {
    active,
    consumePending(threadId: string): boolean {
      const expiresAt = pending.get(threadId);
      if (expiresAt === undefined) return false;
      pending.delete(threadId);
      // oxlint-disable-next-line effecttsgo/global-date -- Synchronous RPC completion signal outside Effect fibers.
      return expiresAt > Date.now();
    },
    clearPending(threadId: string): void {
      pending.delete(threadId);
    },
    signalComplete(threadId: string): boolean {
      const watch = active.get(threadId);
      if (watch !== undefined) {
        Deferred.doneUnsafe(watch, Exit.succeed("completed" as Outcome));
        return true;
      }
      if (!bufferPending) return false;
      // oxlint-disable-next-line effecttsgo/global-date -- Synchronous RPC completion signal outside Effect fibers.
      const now = Date.now();
      prunePending(now);
      pending.set(threadId, now + PENDING_COMPLETION_TTL_MS);
      return true;
    },
  };
}

export const codexCloudWatches = makeCloudWatchRegistry<"completed" | "interrupted">(false);
export const claudeCloudWatches = makeCloudWatchRegistry<"completed" | "interrupted">(true);
export const antigravityCloudWatches = makeCloudWatchRegistry<"completed" | "interrupted" | "idle">(
  true,
);

/**
 * Completes a re-attached Codex cloud turn in this process, as the branch watcher would. Only a
 * turn watching after a restart listens; a live `codex exec` turn ends when its stream does.
 */
export const signalCodexCloudTurnComplete = (threadId: string): boolean =>
  codexCloudWatches.signalComplete(threadId);

/**
 * Completes the watched Claude cloud turn in this process, as the branch watcher would.
 * CloudHandoff calls this for the manual Refresh / Mark done RPC.
 */
export const signalClaudeCloudTurnComplete = (threadId: string): boolean =>
  claudeCloudWatches.signalComplete(threadId);

/**
 * Completes the watched Antigravity remote turn in this process, as the branch watcher would.
 * CloudHandoff calls this for the manual Refresh / Mark done RPC.
 */
export const signalAntigravityCloudTurnComplete = (threadId: string): boolean =>
  antigravityCloudWatches.signalComplete(threadId);
