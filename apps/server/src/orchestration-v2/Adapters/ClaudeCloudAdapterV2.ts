import { claudeCloudSessionUrl } from "@t3tools/contracts/model";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  makeProviderFailure,
  makeProviderFailureTurnItem,
} from "@t3tools/provider-core/server/failure";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import type { ProviderAdapterDriverCreateInput } from "@t3tools/provider-core/server/adapterDriver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import { CLAUDE_EFFORT_LEVELS } from "../../provider/ClaudeModelCatalog.ts";
import { resolveClaudeSdkExecutablePath } from "../../provider/Drivers/ClaudeExecutable.ts";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Exit from "effect/Exit";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import {
  cloudEnvDecryptStepForRef,
  confirmPendingEnvDelivery,
} from "../../peer/handoff/CloudEnvRelay.ts";

import {
  askCloudTrustQuestion,
  cloudPushedFilesFields,
  emitCloudPushBlocked,
  makeCloudToolItemEmitter,
  parseNameStatus,
  type CloudPushedFiles,
  type PendingCloudQuestions,
} from "./cloudTurnItems.ts";
import {
  makeClaudeCloudEventReader,
  makeClaudeCloudItemFold,
  type ClaudeCloudEventPage,
  type ClaudeCloudItem,
} from "./ClaudeCloudTranscript.ts";
import { awaitStopInCloud, stopInCloud } from "./cloudRemoteStops.ts";
import {
  makeClaudeEnvironment,
  mergeClaudeProcessEnvironment,
} from "../../provider/Drivers/ClaudeHome.ts";

export const CLAUDE_CLOUD_DRIVER_KIND = ProviderDriverKind.make("claude-cloud");
export const CLAUDE_CLOUD_PARENT_DRIVER = ProviderDriverKind.make("claudeAgent");

/** How soon a running Claude cloud turn is read again. Quiet turns back off to three times this. */
const CLAUDE_CLOUD_POLL_MS = 12_000;
/** Reads in a row that may fail before origin's branch decides when the turn is done. */
const TRANSCRIPT_FAILURES_ALLOWED = 3;

const ClaudeCloudProviderCapabilitiesV2 = {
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

class ClaudeCloudLaunchError extends Schema.TaggedError<ClaudeCloudLaunchError>()(
  "ClaudeCloudLaunchError",
  {
    message: Schema.String,
  },
) {}

const launchError = (message: string) => new ClaudeCloudLaunchError({ message });

// CSI, OSC and single-character escapes, plus carriage returns PTY output leaves behind.
const ANSI_PATTERN =
  /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]|\r/g;

export function stripAnsiCodes(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

export interface ClaudeCloudPtyOutput {
  readonly sessionId?: string;
  readonly remoteUrl?: string;
}

const TELEPORT_PATTERN = /claude\s+--teleport\s+(\S+)/;
const SESSION_URL_PATTERN = /https:\/\/claude\.ai\/code\/[^\s"'<>\])]+/g;
const SESSION_ID_PATTERN = /session_[A-Za-z0-9_-]+/;

/** Reads the session id and claude.ai URL Claude prints when a cloud session starts. */
export function parseClaudeCloudPtyOutput(output: string): ClaudeCloudPtyOutput {
  const text = stripAnsiCodes(output);
  const teleport = TELEPORT_PATTERN.exec(text);
  const urls = text.match(SESSION_URL_PATTERN) ?? [];
  const remoteUrl = urls.find((url) => url.length > 0)?.replace(/[.,;:]$/, "");
  const sessionId =
    teleport?.[1]?.replace(/["'.,;)]+$/, "") ??
    (remoteUrl === undefined ? SESSION_ID_PATTERN.exec(text)?.[0] : undefined) ??
    (remoteUrl === undefined
      ? undefined
      : (SESSION_ID_PATTERN.exec(remoteUrl)?.[0] ?? remoteUrl.split("/").pop()));
  return {
    ...(sessionId ? { sessionId } : {}),
    ...(remoteUrl ? { remoteUrl } : {}),
  };
}

/** Claude reads this between steps, and moves a command that is still running to the background. */
const STOP_MESSAGE =
  "The user pressed Stop. Stop working on this now: stop any command or subagent that is still running, make no more changes, and wait for the next message.";

const TRUST_PROMPT_PATTERN = /No, exit\s+(?:❯\s*)?Yes, I trust/u;
const TRUST_YES_SELECTED_PATTERN = /❯\s*Yes, I trust/u;
const ARROW_DOWN = "\u001b[B";

const ClaudeCloudJsonResult = Schema.Struct({
  ok: Schema.Boolean,
  session_id: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
});
const decodeClaudeCloudJsonResult = Schema.decodeUnknownOption(ClaudeCloudJsonResult);

export type ClaudeCloudJsonResult =
  | {
      readonly type: "result";
      readonly ok: boolean;
      readonly sessionId?: string;
      readonly remoteUrl?: string;
    }
  | { readonly type: "unknown" };

/** Reads one `claude -p --cloud --output-format json` reply, tolerating surrounding noise. */
export function parseClaudeCloudJsonResult(output: string): ClaudeCloudJsonResult {
  const candidates = stripAnsiCodes(output)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{"));
  for (const candidate of candidates.toReversed()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate) as unknown;
    } catch {
      continue;
    }
    const decoded = Option.getOrUndefined(decodeClaudeCloudJsonResult(parsed));
    if (decoded === undefined) continue;
    return {
      type: "result",
      ok: decoded.ok,
      ...(decoded.session_id ? { sessionId: decoded.session_id } : {}),
      ...(decoded.url ? { remoteUrl: decoded.url } : {}),
    };
  }
  return { type: "unknown" };
}

export function buildClaudeCloudFollowUpArgs(input: {
  readonly taskId: string;
}): ReadonlyArray<string> {
  return ["-p", "--cloud", input.taskId, "--output-format", "json"];
}

/**
 * Claude cloud starts from the pushed commit of the branch it launches from, so unlike Codex
 * there is no checkout step: the agent is already on the cloud branch.
 */
export function claudeCloudOpeningPreamble(branch: string, envStep?: string | null): string {
  return [
    "CT3 Code started this session in Claude Code cloud.",
    `Before doing anything else, run: git fetch origin ${branch} && git checkout -B ${branch} FETCH_HEAD`,
    `${branch} holds the work CT3 Code pushed for this session; stay on it rather than your own claude/ branch.`,
    ...(envStep ? [envStep] : []),
    `When you are done, commit your changes and push them to ${branch} on origin.`,
    "",
    "Your task:",
    "",
  ].join("\n");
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

export interface CloudBranchSummary {
  readonly head?: string;
  readonly branch: string;
  readonly commits: ReadonlyArray<{ readonly sha: string; readonly subject: string }>;
  readonly diffStat: string;
  readonly files: CloudPushedFiles;
}

const MAX_SUMMARY_COMMITS = 10;
const MAX_SUMMARY_STAT_LINES = 25;
const MAX_PATCH_CHARS = 200_000;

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

/** A git runner that reports failure as a nonzero exit code, never as an error. */
export type CloudRunGit = (
  cwd: string,
  args: ReadonlyArray<string>,
) => Effect.Effect<{ readonly exitCode: number; readonly stdout: string }, never, Scope.Scope>;

/** The result a git runner reports when git could not run at all. */
export const noGitResult = () => ({ exitCode: -1, stdout: "" });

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
      runGit(input.cwd, ["diff", "--no-color", "--no-ext-diff", "-M", base, head]),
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
      diff: patch.exitCode === 0 && patch.stdout.length <= MAX_PATCH_CHARS ? patch.stdout : "",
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

type CloudWatchOutcome = "completed" | "interrupted";

const noRefs: ReadonlyMap<string, string> = new Map();

const activeCloudWatches = new Map<string, Deferred.Deferred<CloudWatchOutcome>>();
// Mark-done can land while the turn is still spawning, before its watcher registers.
const pendingCloudCompletions = new Set<string>();

/**
 * Completes the watched Claude cloud turn in this process, as the branch watcher would.
 * CloudHandoff calls this for the manual Refresh / Mark done RPC.
 */
export function signalClaudeCloudTurnComplete(threadId: string): boolean {
  const watch = activeCloudWatches.get(threadId);
  if (watch !== undefined) {
    Deferred.doneUnsafe(watch, Exit.succeed("completed"));
    return true;
  }
  pendingCloudCompletions.add(threadId);
  return true;
}

interface ActiveClaudeCloudTurn {
  turnBaseSha?: string | undefined;
  resultSha?: string | undefined;
  /** The session event this turn starts after, so a restart rebuilds the same items from it. */
  eventCursor?: string | undefined;
  /** Whether a steer was sent that the transcript does not show yet. */
  steerPending: boolean;
  readonly turnInput: ProviderAdapter.ProviderAdapterTurnInput;
  readonly providerTurn: OrchestrationV2ProviderTurn;
  cloudSessionId?: string;
  ptyProcess: PtyAdapter.PtyProcess | null;
  interrupted: boolean;
  terminalEmitted: boolean;
  nextItemOrdinal: number;
}

export type ClaudeCloudAdapterV2DriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | IdAllocator.IdAllocatorV2
  | Path.Path;

export interface ClaudeCloudAdapterV2Options {
  /** How often a running turn is read; the production default is 12 seconds. */
  readonly pollIntervalMs?: number;
  /** How long the first turn waits for `claude --cloud` to create its session. */
  readonly firstTurnTimeoutMs?: number;
}

export const createClaudeCloudAdapterV2 = Effect.fn("ClaudeCloudAdapterV2.create")(function* (
  input: ProviderAdapterDriverCreateInput<ClaudeSettings>,
  options?: ClaudeCloudAdapterV2Options,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  // Optional so driver construction never needs the terminal layer; only the first
  // cloud turn does, and it fails with launch guidance where no PTY exists.
  const ptyAdapter = Option.getOrUndefined(yield* Effect.serviceOption(PtyAdapter.PtyAdapter));
  const path = yield* Path.Path;
  const hostEnvironment = yield* HostProcess.Environment;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const binaryPath = expandHomePath(input.config.binaryPath || "claude", homeDirectory);
  const pollIntervalMs = options?.pollIntervalMs ?? CLAUDE_CLOUD_POLL_MS;
  const firstTurnTimeoutMs = options?.firstTurnTimeoutMs ?? 120_000;
  const mergedEnvironment = yield* mergeClaudeProcessEnvironment(
    { homePath: input.config.homePath, enabled: input.enabled },
    input.environment,
    hostEnvironment,
  );
  const processEnvironment: NodeJS.ProcessEnv = yield* makeClaudeEnvironment(
    { homePath: input.config.homePath },
    mergedEnvironment,
  );

  const readEvents = makeClaudeCloudEventReader({
    spawner,
    binaryPath,
    environment: processEnvironment,
  });

  const protocolError = (detail: string) =>
    new ProviderAdapter.ProviderAdapterProtocolError({ driver: CLAUDE_CLOUD_DRIVER_KIND, detail });

  return ProviderAdapter.ProviderAdapter.of({
    instanceId: input.instanceId,
    driver: CLAUDE_CLOUD_DRIVER_KIND,
    getCapabilities: Effect.fn("ClaudeCloudAdapterV2.getCapabilities")(function () {
      return Effect.succeed(ClaudeCloudProviderCapabilitiesV2);
    }),
    planSelectionTransition: Effect.fn("ClaudeCloudAdapterV2.planSelectionTransition")(function () {
      return Effect.succeed(turnScopedSelectionTransition());
    }),
    openSession: Effect.fn("ClaudeCloudAdapterV2.openSession")(function* (sessionInput) {
      const scope = yield* Effect.scope;
      const now = yield* DateTime.now;
      const cwd = sessionInput.runtimePolicy.cwd ?? process.cwd();
      const sessionEntity: OrchestrationV2ProviderSession = {
        id: sessionInput.providerSessionId,
        driver: CLAUDE_CLOUD_DRIVER_KIND,
        providerInstanceId: input.instanceId,
        status: "ready",
        cwd,
        model: sessionInput.modelSelection.model,
        capabilities: ClaudeCloudProviderCapabilitiesV2,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      };
      const events = yield* Queue.unbounded<
        ProviderAdapter.ProviderAdapterEvent,
        ProviderAdapter.ProviderAdapterError | Cause.Done
      >();
      yield* Effect.addFinalizer(() => Queue.shutdown(events));
      const providerThreads = new Map<string, OrchestrationV2ProviderThread>();
      const activeTurns = new Map<string, ActiveClaudeCloudTurn>();
      const pendingQuestions: PendingCloudQuestions = new Map();

      const emit = (event: ProviderAdapter.ProviderAdapterEvent) =>
        Queue.offer(events, event).pipe(Effect.asVoid);

      const providerRef = (nativeId: string, strength: "strong" | "weak") => ({
        driver: CLAUDE_CLOUD_DRIVER_KIND,
        nativeId,
        strength,
      });

      const emitProviderThread = Effect.fnUntraced(function* (
        providerThread: OrchestrationV2ProviderThread,
      ) {
        providerThreads.set(providerThread.id, providerThread);
        yield* emit({
          type: "provider_thread.updated",
          driver: CLAUDE_CLOUD_DRIVER_KIND,
          providerThread,
        });
      });

      const emitProviderCloudState = Effect.fnUntraced(function* (
        turn: ActiveClaudeCloudTurn,
        update: {
          readonly taskId: string | null;
          readonly status: "running" | "completed" | "failed" | "disconnected";
        },
      ) {
        const { turnInput } = turn;
        const current = turnInput.appThread.providerCloud;
        const { eventCursor: _previousTurn, ...kept } = current ?? {};
        yield* emit({
          type: "app_thread.created",
          driver: CLAUDE_CLOUD_DRIVER_KIND,
          appThread: {
            ...turnInput.appThread,
            providerCloud: {
              ...kept,
              runId: turnInput.runId,
              ...(turn.turnBaseSha ? { turnBaseSha: turn.turnBaseSha } : {}),
              ...(turn.resultSha ? { resultSha: turn.resultSha } : {}),
              ...(turn.eventCursor ? { eventCursor: turn.eventCursor } : {}),
              providerDriver: CLAUDE_CLOUD_DRIVER_KIND,
              branch: current?.branch ?? null,
              remoteUrl: current?.remoteUrl ?? null,
              taskId: update.taskId,
              status: update.status,
            },
          },
        });
      });

      const ensureThread: ProviderAdapter.ProviderAdapterSessionRuntime["ensureThread"] = Effect.fn(
        "ClaudeCloudAdapterV2.ensureThread",
      )(function* (ensureInput) {
        if (ensureInput.existingProviderThread !== undefined) {
          const existing = {
            ...ensureInput.existingProviderThread,
            providerSessionId: sessionInput.providerSessionId,
          };
          providerThreads.set(existing.id, existing);
          return existing;
        }
        const createdAt = yield* DateTime.now;
        const nativeId = sessionInput.initialNativeThreadId ?? `pending:${ensureInput.threadId}`;
        const providerThread: OrchestrationV2ProviderThread = {
          id: idAllocator.derive.providerThread({
            driver: CLAUDE_CLOUD_DRIVER_KIND,
            nativeThreadId: nativeId,
            providerInstanceId: input.instanceId,
          }),
          driver: CLAUDE_CLOUD_DRIVER_KIND,
          providerInstanceId: input.instanceId,
          providerSessionId: sessionInput.providerSessionId,
          appThreadId: ensureInput.threadId,
          ownerNodeId: null,
          nativeThreadRef: sessionInput.initialNativeThreadId
            ? providerRef(sessionInput.initialNativeThreadId, "strong")
            : null,
          nativeConversationHeadRef: null,
          status: sessionInput.initialNativeThreadId ? "idle" : "not_loaded",
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          createdAt,
          updatedAt: createdAt,
        };
        providerThreads.set(providerThread.id, providerThread);
        return providerThread;
      });

      const spawnGit = Effect.fnUntraced(function* (
        gitCwd: string,
        args: ReadonlyArray<string>,
        stdin: "pipe" | "ignore" = "ignore",
      ) {
        const spawnCommand = yield* resolveSpawnCommand("git", args, {
          env: processEnvironment,
          extendEnv: true,
        });
        return yield* spawner.spawn(
          ChildProcess.make(spawnCommand.command, spawnCommand.args, {
            cwd: gitCwd,
            env: processEnvironment,
            extendEnv: true,
            stdin,
            stdout: "pipe",
            stderr: "ignore",
            shell: spawnCommand.shell,
          }),
        );
      });

      const runGit = Effect.fnUntraced(function* (gitCwd: string, args: ReadonlyArray<string>) {
        const child = yield* spawnGit(gitCwd, args);
        const stdout = yield* child.stdout.pipe(
          Stream.decodeText(),
          Stream.runFold(
            () => "",
            (acc, chunk) => acc + chunk,
          ),
        );
        const exitCode = yield* child.exitCode.pipe(Effect.orElseSucceed(() => -1));
        return { exitCode: Number(exitCode), stdout };
      });

      const runGitSafe: CloudRunGit = (gitCwd, args) =>
        runGit(gitCwd, args).pipe(Effect.orElseSucceed(noGitResult));

      const lsRemoteRefs = Effect.fnUntraced(function* (gitCwd: string, branch: string) {
        const result = yield* runGit(gitCwd, ["ls-remote", "origin", `refs/heads/${branch}`]).pipe(
          Effect.orElseSucceed(() => ({ exitCode: -1, stdout: "" })),
        );
        return result.exitCode === 0 ? parseLsRemoteRefs(result.stdout) : new Map<string, string>();
      });

      const finishTurn = Effect.fnUntraced(function* (
        turn: ActiveClaudeCloudTurn,
        outcome:
          | { readonly status: "completed" }
          | { readonly status: "interrupted" }
          | { readonly status: "failed"; readonly message: string },
      ) {
        if (turn.terminalEmitted) return;
        turn.terminalEmitted = true;
        pendingCloudCompletions.delete(turn.turnInput.threadId);
        activeTurns.delete(turn.providerTurn.id);
        const completedAt = yield* DateTime.now;
        const turnInput = turn.turnInput;
        const known = providerThreads.get(turnInput.providerThread.id);
        const taskId =
          known?.nativeThreadRef?.nativeId ??
          ownCloudTaskId(turnInput.appThread, CLAUDE_CLOUD_DRIVER_KIND) ??
          null;
        if (outcome.status === "failed") {
          const failure = makeProviderFailure({
            message: outcome.message,
            class: "unknown",
            retryable: true,
          });
          const failureItemOrdinal = turn.nextItemOrdinal++;
          yield* emit({
            type: "turn_item.updated",
            driver: CLAUDE_CLOUD_DRIVER_KIND,
            turnItem: makeProviderFailureTurnItem({
              driver: CLAUDE_CLOUD_DRIVER_KIND,
              threadId: turnInput.threadId,
              runId: turnInput.runId,
              nodeId: turnInput.rootNodeId,
              providerThreadId: turnInput.providerThread.id,
              providerTurnId: turn.providerTurn.id,
              itemOrdinal: failureItemOrdinal,
              failure,
              occurredAt: completedAt,
            }),
          });
          yield* emit({
            type: "provider_turn.updated",
            driver: CLAUDE_CLOUD_DRIVER_KIND,
            threadId: turnInput.threadId,
            providerTurn: { ...turn.providerTurn, status: "failed", completedAt },
          });
          yield* emitProviderCloudState(turn, { taskId, status: "failed" });
          yield* emit({
            type: "turn.terminal",
            driver: CLAUDE_CLOUD_DRIVER_KIND,
            providerThreadId: turnInput.providerThread.id,
            providerTurnId: turn.providerTurn.id,
            runOrdinal: turnInput.runOrdinal,
            failureItemOrdinal,
            status: "failed",
            failure,
            threadDisposition: "reusable",
          });
          return;
        }
        yield* emit({
          type: "provider_turn.updated",
          driver: CLAUDE_CLOUD_DRIVER_KIND,
          threadId: turnInput.threadId,
          providerTurn: {
            ...turn.providerTurn,
            status: outcome.status === "interrupted" ? "interrupted" : "completed",
            completedAt,
          },
        });
        yield* emitProviderCloudState(turn, {
          taskId,
          status: outcome.status === "interrupted" ? "disconnected" : "completed",
        });
        if (known !== undefined) {
          yield* emitProviderThread({ ...known, status: "idle", updatedAt: completedAt });
        }
        yield* emit({
          type: "turn.terminal",
          driver: CLAUDE_CLOUD_DRIVER_KIND,
          providerThreadId: turnInput.providerThread.id,
          providerTurnId: turn.providerTurn.id,
          runOrdinal: turnInput.runOrdinal,
          status: outcome.status === "interrupted" ? "interrupted" : "completed",
          failure: null,
          threadDisposition: "reusable",
        });
      });

      const sendCloudMessage = Effect.fnUntraced(function* (
        taskId: string,
        promptText: string,
        turnCwd: string,
      ) {
        const args = buildClaudeCloudFollowUpArgs({ taskId });
        const spawnCommand = yield* resolveSpawnCommand(binaryPath, args, {
          env: processEnvironment,
          extendEnv: true,
        });
        const child = yield* spawner.spawn(
          ChildProcess.make(spawnCommand.command, spawnCommand.args, {
            cwd: turnCwd,
            env: processEnvironment,
            extendEnv: true,
            stdin: "pipe",
            stdout: "pipe",
            stderr: "pipe",
            shell: spawnCommand.shell,
          }),
        );
        yield* Stream.run(Stream.make(new TextEncoder().encode(promptText)), child.stdin).pipe(
          Effect.mapError(() => launchError("Claude cloud could not receive the follow-up.")),
        );
        let stderrTail = "";
        const drainStderr = child.stderr.pipe(
          Stream.decodeText(),
          Stream.runForEach((chunk) =>
            Effect.sync(() => {
              stderrTail = (stderrTail + chunk).slice(-4096);
            }),
          ),
          Effect.ignoreCause({ log: true }),
        );
        const readStdout = child.stdout.pipe(
          Stream.decodeText(),
          Stream.runFold(
            () => "",
            (acc, chunk) => acc + chunk,
          ),
        );
        const [stdout] = yield* Effect.all([readStdout, drainStderr], {
          concurrency: "unbounded",
        });
        const exitCode = yield* child.exitCode.pipe(Effect.orElseSucceed(() => -1));
        const parsed = parseClaudeCloudJsonResult(stdout);
        if (parsed.type !== "result" || !parsed.ok) {
          const detail = stderrTail.trim();
          return yield* launchError(
            detail
              ? `Claude cloud follow-up failed: ${detail}`
              : `Claude cloud follow-up exited with code ${Number(exitCode)}.`,
          );
        }
        return parsed;
      });

      /**
       * The CLI cannot interrupt a cloud session, so the agent is asked to stop. Waits for its turn
       * to end, or the next message would take that ending for its own.
       */
      const stopRemoteTurn = Effect.fn("ClaudeCloudAdapterV2.stopRemoteTurn")(
        function* (sessionId: string, turnCwd: string) {
          yield* sendCloudMessage(sessionId, STOP_MESSAGE, turnCwd);
          while (true) {
            const newest = yield* readEvents({ sessionId, cwd: turnCwd, cursor: { limit: 5 } });
            if (newest.events.at(-1)?.type === "turn_end") return;
            yield* Effect.sleep(Duration.millis(pollIntervalMs / 4));
          }
        },
        Effect.scoped,
        Effect.timeoutOption("1 minute"),
        Effect.asVoid,
        Effect.ignoreCause({ log: true }),
      );
      const stopTurn = (turn: ActiveClaudeCloudTurn, sessionId: string) =>
        stopInCloud(
          turn.turnInput.threadId,
          stopRemoteTurn(sessionId, turn.turnInput.runtimePolicy.cwd ?? cwd),
        );

      const startTurn: ProviderAdapter.ProviderAdapterSessionRuntime["startTurn"] = Effect.fn(
        "ClaudeCloudAdapterV2.startTurn",
      )(function* (turnInput) {
        const startedAt = yield* DateTime.now;
        const reattach = isCloudReattachTurn(turnInput.appThread, turnInput.runId);
        const cloudState = turnInput.appThread.providerCloud;
        const turnBaseSha =
          (reattach ? cloudState?.turnBaseSha : undefined) ??
          cloudState?.resultSha ??
          cloudState?.snapshotSha;
        const nativeTurnId = `cloud:${turnInput.runId}`;
        const providerTurn: OrchestrationV2ProviderTurn = {
          id: idAllocator.derive.providerTurn({
            driver: CLAUDE_CLOUD_DRIVER_KIND,
            nativeTurnId,
          }),
          providerThreadId: turnInput.providerThread.id,
          nodeId: turnInput.rootNodeId,
          runAttemptId: turnInput.attemptId,
          nativeTurnRef: providerRef(nativeTurnId, "weak"),
          ordinal: turnInput.providerTurnOrdinal,
          status: "running",
          startedAt,
          completedAt: null,
          model: turnInput.modelSelection.model,
        };
        const turn: ActiveClaudeCloudTurn = {
          turnBaseSha,
          eventCursor: reattach ? cloudState?.eventCursor : undefined,
          steerPending: false,
          turnInput,
          providerTurn,
          ptyProcess: null,
          interrupted: false,
          terminalEmitted: false,
          nextItemOrdinal: Math.max(1, turnInput.providerTurnOrdinal) * 100 + 1,
        };
        activeTurns.set(providerTurn.id, turn);
        yield* emit({
          type: "provider_turn.updated",
          driver: CLAUDE_CLOUD_DRIVER_KIND,
          threadId: turnInput.threadId,
          providerTurn,
        });
        yield* emitProviderThread({
          ...turnInput.providerThread,
          providerSessionId: sessionInput.providerSessionId,
          status: "active",
          updatedAt: startedAt,
        });

        const providerCloud = turnInput.appThread.providerCloud;
        // The opening preamble (env key) goes to the provider only; the stored message stays
        // exactly what the user typed.
        const openingPreamble =
          needsCloudCheckout(turnInput.appThread, CLAUDE_CLOUD_DRIVER_KIND) && providerCloud?.branch
            ? claudeCloudOpeningPreamble(
                providerCloud.branch,
                cloudEnvDecryptStepForRef(providerCloud.envRef),
              )
            : "";
        const promptText =
          openingPreamble +
          (turnInput.message.text.trim().length > 0
            ? turnInput.message.text
            : "Continue where you left off.");
        const turnCwd = turnInput.runtimePolicy.cwd ?? cwd;
        const branch = turnInput.appThread.providerCloud?.branch ?? null;
        const turnScope = yield* Scope.fork(scope, "sequential");

        const emitAssistantNote = Effect.fnUntraced(function* (
          text: string,
          kind = "status",
          position?: { readonly nativeItemId: string; readonly ordinal: number },
        ) {
          const at = yield* DateTime.now;
          const nativeItemId =
            position?.nativeItemId ?? `${providerTurn.id}:${kind}:${turn.nextItemOrdinal}`;
          const ordinal = position?.ordinal ?? turn.nextItemOrdinal++;
          const nodeId = idAllocator.derive.nodeFromProviderItem({
            driver: CLAUDE_CLOUD_DRIVER_KIND,
            nativeItemId,
          });
          const messageId = idAllocator.derive.messageFromProviderItem({
            driver: CLAUDE_CLOUD_DRIVER_KIND,
            nativeItemId,
          });
          yield* emit({
            type: "node.updated",
            driver: CLAUDE_CLOUD_DRIVER_KIND,
            node: {
              id: nodeId,
              threadId: turnInput.threadId,
              runId: turnInput.runId,
              parentNodeId: turnInput.rootNodeId,
              rootNodeId: turnInput.rootNodeId,
              kind: "assistant_message",
              status: "completed",
              countsForRun: false,
              providerThreadId: turnInput.providerThread.id,
              providerTurnId: providerTurn.id,
              nativeItemRef: providerRef(nativeItemId, "strong"),
              runtimeRequestId: null,
              checkpointScopeId: null,
              startedAt: at,
              completedAt: at,
            },
          });
          yield* emit({
            type: "turn_item.updated",
            driver: CLAUDE_CLOUD_DRIVER_KIND,
            turnItem: {
              id: idAllocator.derive.turnItemFromProviderItem({
                driver: CLAUDE_CLOUD_DRIVER_KIND,
                nativeItemId,
              }),
              threadId: turnInput.threadId,
              runId: turnInput.runId,
              nodeId,
              providerThreadId: turnInput.providerThread.id,
              providerTurnId: providerTurn.id,
              nativeItemRef: providerRef(nativeItemId, "strong"),
              parentItemId: null,
              ordinal,
              status: "completed",
              title: null,
              startedAt: at,
              completedAt: at,
              updatedAt: at,
              type: "assistant_message",
              messageId,
              text,
              streaming: false,
            },
          });
          yield* emit({
            type: "message.updated",
            driver: CLAUDE_CLOUD_DRIVER_KIND,
            message: {
              id: messageId,
              threadId: turnInput.threadId,
              runId: turnInput.runId,
              nodeId,
              role: "assistant",
              text,
              attachments: [],
              streaming: false,
              createdBy: "agent",
              creationSource: "provider",
              createdAt: at,
              updatedAt: at,
            },
          });
        });

        const emitToolItem = makeCloudToolItemEmitter({
          driver: CLAUDE_CLOUD_DRIVER_KIND,
          idAllocator,
          turnInput,
          providerTurn,
          emit,
        });

        const firstEventOrdinal = turn.nextItemOrdinal;
        const emitTranscriptItem = Effect.fnUntraced(function* (item: ClaudeCloudItem) {
          const position = {
            nativeItemId: `${providerTurn.id}:event:${item.index}`,
            ordinal: firstEventOrdinal + item.index,
          };
          turn.nextItemOrdinal = Math.max(turn.nextItemOrdinal, position.ordinal + 1);
          if (item.type === "message") {
            sawReply = true;
            yield* emitAssistantNote(item.text, "reply", position);
            if (item.text.toLowerCase().includes("env ok")) {
              yield* confirmPendingEnvDelivery({
                threadId: turnInput.threadId,
                ref: turnInput.appThread.providerCloud?.envRef,
              }).pipe(Effect.ignoreCause({ log: true }));
            }
            return;
          }
          const { done, failed } = item;
          if (item.type === "command" && done && /\bgit\b[^\n]*\bpush\b/u.test(item.input)) {
            pushDenied = failed && /\b403\b/u.test(item.output ?? "");
          }
          yield* emitToolItem({
            ...position,
            done,
            failed,
            fields:
              item.type === "command"
                ? {
                    type: "command_execution",
                    title: null,
                    input: item.input,
                    ...(item.description === undefined ? {} : { description: item.description }),
                    ...(item.output === undefined ? {} : { output: item.output }),
                    ...(item.exitCode === undefined ? {} : { exitCode: item.exitCode }),
                  }
                : item.type === "file"
                  ? {
                      type: "file_change",
                      title: null,
                      fileName: item.fileName,
                      ...(item.operation === "edit" ? { operation: "edit" } : {}),
                      ...(item.oldStr === undefined ? {} : { oldStr: item.oldStr }),
                      ...(item.newStr === undefined ? {} : { newStr: item.newStr }),
                    }
                  : {
                      type: "dynamic_tool",
                      title: null,
                      toolName: item.toolName,
                      input: item.input,
                      ...(item.output === undefined ? {} : { output: item.output }),
                    },
          });
        });
        let sawReply = false;
        let pushDenied = false;

        const sessionLink = (taskId: string | null) => {
          const url = claudeCloudSessionUrl(taskId);
          return url === null ? "claude.ai" : `[claude.ai](${url})`;
        };

        const recordTask = Effect.fnUntraced(function* (taskId: string) {
          turn.cloudSessionId = taskId;
          const known = providerThreads.get(turnInput.providerThread.id);
          const updated: OrchestrationV2ProviderThread = {
            ...(known ?? turnInput.providerThread),
            nativeThreadRef: providerRef(taskId, "strong"),
            status: "active",
            updatedAt: yield* DateTime.now,
          };
          yield* emitProviderThread(updated);
          yield* emitProviderCloudState(turn, { taskId, status: "running" });
        });

        /**
         * Follows the session's own transcript to its turn end. Origin's branch only decides when
         * the transcript cannot be read, since a push can land long before the reply does.
         */
        const watchTurn = Effect.fnUntraced(function* (
          sessionId: string,
          transcript: "from-start" | "from-cursor" | "unavailable",
        ) {
          const completion = yield* Deferred.make<CloudWatchOutcome>();
          activeCloudWatches.set(turnInput.threadId, completion);
          if (pendingCloudCompletions.delete(turnInput.threadId)) {
            Deferred.doneUnsafe(completion, Exit.succeed("completed"));
          }
          const fold = makeClaudeCloudItemFold();
          let cursor = turn.eventCursor;
          let failures = transcript === "unavailable" ? TRANSCRIPT_FAILURES_ALLOWED : 0;
          let steerPolls = 0;

          const readNewEvents = Effect.fnUntraced(function* () {
            const read = (at: Parameters<typeof readEvents>[0]["cursor"]) =>
              readEvents({ sessionId, cwd: turnCwd, cursor: at });
            const pages: Array<ClaudeCloudEventPage> = [];
            if (cursor === undefined) {
              // The newest page comes first, so an already long first turn is walked back to its start.
              const newest = yield* read({});
              pages.push(newest);
              let oldest = newest;
              while (oldest.more && oldest.firstId !== null) {
                oldest = yield* read({ before: oldest.firstId });
                pages.unshift(oldest);
              }
              if (newest.lastId === null) return [];
              cursor = newest.lastId;
              turn.eventCursor = oldest.firstId ?? pages[1]?.firstId ?? newest.lastId;
              yield* emitProviderCloudState(turn, { taskId: sessionId, status: "running" });
            } else {
              let after: string = cursor;
              let more = true;
              while (more) {
                const page: ClaudeCloudEventPage = yield* read({ after });
                pages.push(page);
                more = page.more && page.lastId !== null && page.lastId !== after;
                after = page.lastId ?? after;
              }
              cursor = after;
            }
            const events = pages.flatMap((page) => page.events);
            for (const item of fold.apply(events)) yield* emitTranscriptItem(item);
            return events;
          });

          return yield* Effect.gen(function* () {
            const remote = branch === null ? noRefs : yield* lsRemoteRefs(turnCwd, branch);
            const baseline =
              branch === null
                ? noRefs
                : turnBaseSha
                  ? new Map([[`refs/heads/${branch}`, turnBaseSha]])
                  : reattach
                    ? yield* cloudReattachBaseline(runGitSafe, { cwd: turnCwd, branch, remote })
                    : remote;
            let delayMs = reattach ? 0 : pollIntervalMs / 4;
            while (true) {
              const outcome = yield* Effect.raceFirst(
                Deferred.await(completion),
                Effect.sleep(Duration.millis(delayMs)).pipe(Effect.as("poll" as const)),
              );
              if (outcome !== "poll") {
                // Refresh / Mark done still collects what the session said since the last read.
                if (outcome === "completed" && transcript !== "unavailable") {
                  yield* readNewEvents().pipe(Effect.ignore);
                }
                return { outcome, baseline };
              }
              if (transcript !== "unavailable") {
                const read = yield* readNewEvents().pipe(
                  Effect.tapError((error) =>
                    Effect.logWarning("Claude cloud transcript read failed", {
                      threadId: turnInput.threadId,
                      detail: error.detail,
                    }),
                  ),
                  Effect.option,
                );
                failures = Option.isNone(read) ? failures + 1 : 0;
                const events = Option.getOrElse(read, () => []);
                if (turn.steerPending) {
                  turn.steerPending = false;
                  steerPolls = 2;
                }
                if (events.some((event) => event.type === "prompt")) steerPolls = 0;
                if (Option.isSome(read) && fold.ended() && steerPolls-- <= 0) {
                  return { outcome: "completed" as const, baseline };
                }
                delayMs =
                  events.length > 0
                    ? pollIntervalMs
                    : Math.min(Math.max(delayMs, pollIntervalMs) * 1.5, pollIntervalMs * 3);
              } else {
                delayMs = pollIntervalMs;
              }
              if (failures >= TRANSCRIPT_FAILURES_ALLOWED && branch !== null) {
                const next = yield* lsRemoteRefs(turnCwd, branch);
                if (cloudBranchAdvanced({ baseline, next, branch })) {
                  return { outcome: "completed" as const, baseline };
                }
              }
            }
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (activeCloudWatches.get(turnInput.threadId) === completion) {
                  activeCloudWatches.delete(turnInput.threadId);
                }
              }),
            ),
          );
        });

        const spawnFirstTurn = Effect.fnUntraced(function* () {
          if (branch === null) {
            return yield* launchError(
              "This Claude cloud thread does not record a branch to launch from.",
            );
          }
          const top = yield* runGit(turnCwd, ["rev-parse", "--show-toplevel"]).pipe(
            Effect.map((result) => result.stdout.trim() || turnCwd),
            Effect.orElseSucceed(() => turnCwd),
          );
          yield* runGit(top, [
            "fetch",
            "--no-write-fetch-head",
            "origin",
            `refs/heads/${branch}:refs/remotes/origin/${branch}`,
          ]).pipe(
            Effect.flatMap((result) =>
              result.exitCode === 0
                ? Effect.void
                : Effect.fail(launchError(`git fetch origin ${branch} failed.`)),
            ),
          );
          const stamp = `${DateTime.formatIso(startedAt)
            .replaceAll(/[^0-9A-Za-z]/g, "")
            .slice(0, 14)}-${turnInput.threadId
            .replaceAll(/[^a-zA-Z0-9]/g, "")
            .slice(-8)
            .toLowerCase()}`;
          const worktreePath = path.join(
            path.dirname(top),
            `.t3-cloud-${path.basename(top)}-${stamp}`,
          );
          yield* runGit(top, [
            "worktree",
            "add",
            "--no-checkout",
            "--detach",
            worktreePath,
            `refs/remotes/origin/${branch}`,
          ]).pipe(
            Effect.flatMap((result) =>
              result.exitCode === 0
                ? Effect.void
                : Effect.fail(launchError("git worktree add for the Claude cloud launch failed.")),
            ),
          );
          const cleanupWorktree = runGit(top, ["worktree", "remove", "--force", worktreePath]).pipe(
            Effect.ignoreCause({ log: true }),
          );
          return yield* Effect.gen(function* () {
            // Claude needs a clean Git index at the pushed commit. Materializing every file
            // also hits Windows path limits on deeply nested repositories.
            if ((yield* runGit(worktreePath, ["read-tree", "HEAD"])).exitCode !== 0) {
              return yield* launchError("Could not read the Claude cloud launch commit.");
            }
            const files = yield* spawnGit(worktreePath, ["ls-files", "-z"]);
            const index = yield* spawnGit(
              worktreePath,
              ["update-index", "--skip-worktree", "-z", "--stdin"],
              "pipe",
            );
            yield* Stream.run(files.stdout, index.stdin);
            if ((yield* files.exitCode) !== 0 || (yield* index.exitCode) !== 0) {
              return yield* launchError("Could not prepare the Claude cloud launch index.");
            }
            // `claude --cloud` refuses to run without an interactive terminal, so the first
            // turn launches through a PTY in the temporary worktree checked out to the branch.
            if (ptyAdapter === undefined) {
              return yield* launchError(
                "This server has no terminal to launch `claude --cloud` through. Claude cloud turns can only start where CT3 Code runs a terminal.",
              );
            }
            // node-pty on Windows does no PATH/PATHEXT lookup, so a bare `claude` fails to spawn.
            const ptyBinaryPath = yield* resolveClaudeSdkExecutablePath(
              binaryPath,
              processEnvironment,
            );
            const effort = getModelSelectionStringOptionValue(turnInput.modelSelection, "effort");
            const process = yield* ptyAdapter.spawn({
              shell: ptyBinaryPath,
              args: [
                ...(turnInput.modelSelection.model === "default"
                  ? []
                  : ["--model", turnInput.modelSelection.model]),
                ...(CLAUDE_EFFORT_LEVELS.some((level) => level === effort)
                  ? ["--effort", effort!]
                  : []),
                "--cloud",
                promptText,
              ],
              cwd: worktreePath,
              cols: 120,
              rows: 30,
              env: processEnvironment,
            });
            turn.ptyProcess = process;
            const exited = yield* Deferred.make<PtyAdapter.PtyExitEvent>();
            let output = "";
            const trustAsked = yield* Deferred.make<void>();
            const unsubscribeData = process.onData((chunk) => {
              output += chunk;
              if (TRUST_PROMPT_PATTERN.test(stripAnsiCodes(output))) {
                Deferred.doneUnsafe(trustAsked, Exit.void);
              }
            });
            const unsubscribeExit = process.onExit((event) => {
              Deferred.doneUnsafe(exited, Exit.succeed(event));
            });
            const waitForExit = Deferred.await(exited).pipe(
              Effect.timeoutOption(Duration.millis(firstTurnTimeoutMs)),
            );
            const answerTrustPrompt = Effect.gen(function* () {
              const trusted = yield* askCloudTrustQuestion({
                driver: CLAUDE_CLOUD_DRIVER_KIND,
                vendor: "Claude Code",
                folder: top,
                idAllocator,
                providerSessionId: sessionInput.providerSessionId,
                turnInput,
                providerTurn,
                emit,
                pending: pendingQuestions,
                ordinal: turn.nextItemOrdinal++,
              });
              if (!trusted) {
                return yield* launchError(
                  "Claude Code starts cloud sessions only from a repository you trust. Send a message to be asked again.",
                );
              }
              for (let step = 0; step < 3; step++) {
                output = "";
                process.write(ARROW_DOWN);
                yield* Effect.sleep(Duration.millis(300));
                if (TRUST_YES_SELECTED_PATTERN.test(stripAnsiCodes(output))) {
                  process.write("\r");
                  return;
                }
              }
              return yield* launchError(
                `CT3 Code could not answer Claude Code's trust prompt. Run \`claude\` in ${top} once, choose Yes, then send again.`,
              );
            });
            const waited = yield* Effect.raceFirst(
              waitForExit.pipe(Effect.map((exit) => ({ type: "exit" as const, exit }))),
              Deferred.await(trustAsked).pipe(Effect.as({ type: "trust" as const })),
            ).pipe(
              Effect.flatMap((first) =>
                first.type === "exit"
                  ? Effect.succeed(first.exit)
                  : Effect.raceFirst(
                      Deferred.await(exited).pipe(Effect.as(true)),
                      answerTrustPrompt.pipe(Effect.as(false)),
                    ).pipe(Effect.andThen(waitForExit)),
              ),
              Effect.tapError(() => Effect.sync(() => process.kill())),
              Effect.ensuring(
                Effect.sync(() => {
                  unsubscribeData();
                  unsubscribeExit();
                }),
              ),
            );
            if (Option.isNone(waited)) {
              process.kill();
            }
            const parsed = parseClaudeCloudPtyOutput(output);
            if (parsed.sessionId === undefined) {
              const detail = stripAnsiCodes(output).trim().split(/\r?\n/).filter(Boolean).pop();
              return yield* launchError(
                detail
                  ? `Claude cloud did not report a session: ${detail}`
                  : "Claude cloud did not report a session id.",
              );
            }
            yield* recordTask(parsed.sessionId);
            return parsed.sessionId;
          }).pipe(Effect.ensuring(cleanupWorktree));
        });

        const spawnFollowUp = Effect.fnUntraced(function* (taskId: string) {
          // Read before sending: anything the session says after this event belongs to this turn.
          const newest = yield* readEvents({
            sessionId: taskId,
            cwd: turnCwd,
            cursor: { limit: 1 },
          }).pipe(Effect.option);
          turn.eventCursor = Option.getOrUndefined(newest)?.lastId ?? undefined;
          const parsed = yield* sendCloudMessage(taskId, promptText, turnCwd);
          const sessionId = parsed.sessionId ?? taskId;
          yield* recordTask(sessionId);
          return sessionId;
        });

        const postResult = Effect.fnUntraced(function* (
          sessionId: string,
          baseline: ReadonlyMap<string, string>,
        ) {
          const summary =
            branch === null
              ? null
              : yield* gatherCloudBranchSummary(runGitSafe, {
                  cwd: turnCwd,
                  branch,
                  baseline,
                  next: yield* lsRemoteRefs(turnCwd, branch),
                });
          turn.resultSha = summary?.head;
          const files = summary === null ? null : cloudPushedFilesFields(summary.files);
          if (files !== null) {
            yield* emitToolItem({
              nativeItemId: `${providerTurn.id}:pushed`,
              ordinal: turn.nextItemOrdinal++,
              done: true,
              failed: false,
              fields: files,
            });
          }
          if (summary === null && pushDenied) {
            yield* emitCloudPushBlocked({
              driver: CLAUDE_CLOUD_DRIVER_KIND,
              vendor: "Claude",
              idAllocator,
              turnInput,
              providerTurn,
              emit,
              ordinal: turn.nextItemOrdinal++,
            });
          }
          // The agent's own reply is the turn's answer; this note stands in when it is unreadable.
          if (sawReply) return;
          yield* emitAssistantNote(
            [
              summary === null
                ? "Claude Code cloud finished this turn without pushing new commits."
                : formatCloudBranchSummary(summary),
              "",
              `CT3 Code could not read its reply. Read it on ${sessionLink(sessionId)}.`,
            ].join("\n"),
            "result",
          );
        });

        const runTurn = Effect.gen(function* () {
          const knownTaskId =
            turnInput.providerThread.nativeThreadRef?.nativeId ??
            ownCloudTaskId(turnInput.appThread, CLAUDE_CLOUD_DRIVER_KIND);
          let sessionId: string;
          if (reattach && knownTaskId !== undefined) {
            sessionId = knownTaskId;
            yield* recordTask(sessionId);
          } else if (knownTaskId === undefined) {
            sessionId = yield* spawnFirstTurn();
          } else {
            yield* awaitStopInCloud(turnInput.threadId);
            if (turn.interrupted) return yield* finishTurn(turn, { status: "interrupted" });
            sessionId = yield* spawnFollowUp(knownTaskId);
            if (turn.interrupted) yield* stopTurn(turn, sessionId);
          }
          if (turn.interrupted) {
            yield* finishTurn(turn, { status: "interrupted" });
            return;
          }
          const watched = yield* watchTurn(
            sessionId,
            turn.eventCursor !== undefined
              ? "from-cursor"
              : knownTaskId === undefined || (reattach && turnInput.providerTurnOrdinal <= 1)
                ? "from-start"
                : "unavailable",
          );
          if (turn.interrupted || watched.outcome === "interrupted") {
            yield* finishTurn(turn, { status: "interrupted" });
          } else {
            yield* postResult(sessionId, watched.baseline).pipe(Effect.ignoreCause({ log: true }));
            yield* finishTurn(turn, { status: "completed" });
          }
        }).pipe(
          Effect.provideService(Scope.Scope, turnScope),
          Effect.catchCause((cause) => {
            const squashed = Cause.squash(cause);
            return turn.interrupted
              ? finishTurn(turn, { status: "interrupted" })
              : finishTurn(turn, {
                  status: "failed",
                  message:
                    squashed instanceof Error ? squashed.message : "Claude cloud failed to run.",
                });
          }),
          Effect.ensuring(Scope.close(turnScope, Exit.void)),
        );
        yield* runTurn.pipe(Effect.forkIn(scope));
      });

      yield* emit({
        type: "provider_session.updated",
        driver: CLAUDE_CLOUD_DRIVER_KIND,
        providerSession: sessionEntity,
      });

      return {
        instanceId: input.instanceId,
        driver: CLAUDE_CLOUD_DRIVER_KIND,
        providerSessionId: sessionInput.providerSessionId,
        providerSession: sessionEntity,
        canResumeAfterRestart: true,
        events: Stream.fromQueue(events),
        ensureThread,
        resumeThread: Effect.fn("ClaudeCloudAdapterV2.resumeThread")((resumeInput) =>
          Effect.sync(() => {
            const resumed = {
              ...resumeInput.providerThread,
              providerSessionId: sessionInput.providerSessionId,
            };
            providerThreads.set(resumed.id, resumed);
            return resumed;
          }),
        ),
        startTurn,
        steerTurn: Effect.fn("ClaudeCloudAdapterV2.steerTurn")(function* (steerInput) {
          const active = activeTurns.get(steerInput.providerTurnId);
          if (
            !active?.cloudSessionId ||
            active.interrupted ||
            active.turnInput.threadId !== steerInput.threadId ||
            active.turnInput.runId !== steerInput.runId
          ) {
            return yield* protocolError("Claude cloud is not accepting input for this turn.");
          }
          if (!steerInput.message.text.trim() || steerInput.message.attachments.length > 0) {
            return yield* protocolError("Claude cloud steering requires a text-only message.");
          }
          yield* sendCloudMessage(
            active.cloudSessionId,
            steerInput.message.text,
            active.turnInput.runtimePolicy.cwd ?? cwd,
          ).pipe(
            Effect.scoped,
            Effect.mapError((cause) => protocolError(cause.message)),
          );
          active.steerPending = true;
        }),
        interruptTurn: Effect.fn("ClaudeCloudAdapterV2.interruptTurn")(function* (interruptInput) {
          const active = activeTurns.get(interruptInput.providerTurnId);
          if (active === undefined) return;
          active.interrupted = true;
          active.ptyProcess?.kill();
          const watch = activeCloudWatches.get(active.turnInput.threadId);
          if (watch !== undefined) {
            Deferred.doneUnsafe(watch, Exit.succeed("interrupted"));
          }
          // A follow-up still being sent is stopped once it has arrived; killing it halfway would
          // leave unknown whether Claude got it.
          if (active.cloudSessionId) {
            yield* stopTurn(active, active.cloudSessionId);
          }
        }),
        respondToRuntimeRequest: Effect.fn("ClaudeCloudAdapterV2.respondToRuntimeRequest")(
          function* (responseInput) {
            const question = pendingQuestions.get(responseInput.requestId);
            if (question === undefined || responseInput.answers === undefined) {
              return yield* new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
                driver: CLAUDE_CLOUD_DRIVER_KIND,
                requestId: responseInput.requestId,
                cause: protocolError("Claude cloud is no longer waiting for this answer."),
              });
            }
            yield* Deferred.succeed(question, responseInput.answers);
          },
        ),
        readThreadSnapshot: Effect.fn("ClaudeCloudAdapterV2.readThreadSnapshot")(
          function* (snapshotInput) {
            return yield* protocolError(
              `Claude cloud thread ${snapshotInput.providerThread.id} cannot be read back; follow it on claude.ai.`,
            );
          },
        ),
        rollbackThread: Effect.fn("ClaudeCloudAdapterV2.rollbackThread")(function* (rollbackInput) {
          return yield* new ProviderAdapter.ProviderAdapterRollbackThreadError({
            driver: CLAUDE_CLOUD_DRIVER_KIND,
            providerThreadId: rollbackInput.providerThread.id,
            cause: protocolError("Claude cloud threads cannot be rolled back."),
          });
        }),
        forkThread: Effect.fn("ClaudeCloudAdapterV2.forkThread")(function* (forkInput) {
          return yield* new ProviderAdapter.ProviderAdapterForkThreadError({
            driver: CLAUDE_CLOUD_DRIVER_KIND,
            providerThreadId: forkInput.sourceProviderThread.id,
            cause: protocolError("Claude cloud threads cannot be forked."),
          });
        }),
      } satisfies ProviderAdapter.ProviderAdapterSessionRuntime;
    }),
  });
});
