import {
  claudeCloudSessionUrl,
  ClaudeSettings,
  ProviderDriverKind,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
} from "@t3tools/contracts";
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
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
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
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { cloudEnvDecryptStepForRef } from "../../peer/handoff/CloudEnvRelay.ts";

import {
  makeClaudeEnvironment,
  mergeClaudeProcessEnvironment,
} from "../../provider/Drivers/ClaudeHome.ts";

export const CLAUDE_CLOUD_DRIVER_KIND = ProviderDriverKind.make("claude-cloud");
export const CLAUDE_CLOUD_PARENT_DRIVER = ProviderDriverKind.make("claudeAgent");

/** How often a running Claude cloud turn asks origin whether its branch moved. */
const CLAUDE_CLOUD_POLL_MS = 15_000;

const ClaudeCloudProviderCapabilitiesV2 = {
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: false,
    supportsProviderSwitchingViaHandoff: false,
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
    // Claude cloud exposes no documented stop from the CLI; stopping on claude.ai is the user's.
    supportsInterrupt: false,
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
  readonly prompt: string;
  readonly taskId: string;
}): ReadonlyArray<string> {
  return ["-p", input.prompt, "--cloud", input.taskId, "--output-format", "json"];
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

/**
 * Whether origin moved past the baseline a turn started from: the watched branch gained a
 * commit, or Claude pushed one of its own `claude/*` branches in the meantime.
 */
export function cloudBranchAdvanced(input: {
  readonly baseline: ReadonlyMap<string, string>;
  readonly next: ReadonlyMap<string, string>;
  readonly branch: string;
}): boolean {
  const watched = `refs/heads/${input.branch}`;
  const nextSha = input.next.get(watched);
  if (nextSha !== undefined && input.baseline.get(watched) !== nextSha) return true;
  for (const ref of input.next.keys()) {
    if (ref.startsWith("refs/heads/claude/") && !input.baseline.has(ref)) return true;
  }
  return false;
}

/**
 * A cloud turn that starts while its thread still reads `running` with a task id is a server
 * restart picking an in-flight task back up: the prompt already reached the cloud, so the adapter
 * only watches. Every normal turn ends by moving the status off `running`.
 */
export function isCloudReattachTurn(appThread: Pick<OrchestrationV2AppThread, "providerCloud">) {
  const cloud = appThread.providerCloud;
  return cloud?.status === "running" && cloud.taskId !== null && cloud.taskId !== undefined;
}

/** The ref a cloud turn moved: the watched branch if it advanced, else a new `claude/*` branch. */
export function cloudAdvancedRef(input: {
  readonly baseline: ReadonlyMap<string, string>;
  readonly next: ReadonlyMap<string, string>;
  readonly branch: string;
}): string | undefined {
  const watched = `refs/heads/${input.branch}`;
  const nextSha = input.next.get(watched);
  if (nextSha !== undefined && input.baseline.get(watched) !== nextSha) return watched;
  return [...input.next.keys()]
    .filter((ref) => ref.startsWith("refs/heads/claude/") && !input.baseline.has(ref))
    .toSorted()
    .pop();
}

export interface CloudBranchSummary {
  readonly branch: string;
  readonly commits: ReadonlyArray<{ readonly sha: string; readonly subject: string }>;
  readonly diffStat: string;
}

const MAX_SUMMARY_COMMITS = 10;
const MAX_SUMMARY_STAT_LINES = 25;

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
 * watched branch's sha when the turn began; without one only the newest commits are listed.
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
  const fetched = yield* runGit(input.cwd, ["fetch", "origin", branch]);
  if (fetched.exitCode !== 0) return { branch, commits: [], diffStat: "" };
  const log = yield* runGit(input.cwd, [
    "log",
    "--format=%h%x09%s",
    "-n",
    "30",
    base === undefined ? "FETCH_HEAD" : `${base}..FETCH_HEAD`,
  ]);
  const stat =
    base === undefined
      ? noGitResult()
      : yield* runGit(input.cwd, ["diff", "--stat", "--no-color", base, "FETCH_HEAD"]);
  return {
    branch,
    commits: log.exitCode === 0 ? parseCloudCommitLog(log.stdout) : [],
    diffStat: stat.exitCode === 0 ? stat.stdout.trim() : "",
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
  readonly turnInput: ProviderAdapter.ProviderAdapterTurnInput;
  readonly providerTurn: OrchestrationV2ProviderTurn;
  cloudSessionId?: string;
  child: ChildProcessSpawner.ChildProcessHandle | null;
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
  /** Branch-watch poll cadence; the production default is 15 seconds. */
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
        turnInput: ProviderAdapter.ProviderAdapterTurnInput,
        update: {
          readonly taskId: string | null;
          readonly status: "running" | "completed" | "failed" | "disconnected";
        },
      ) {
        const current = turnInput.appThread.providerCloud;
        yield* emit({
          type: "app_thread.created",
          driver: CLAUDE_CLOUD_DRIVER_KIND,
          appThread: {
            ...turnInput.appThread,
            providerCloud: {
              providerDriver: CLAUDE_CLOUD_DRIVER_KIND,
              branch: current?.branch ?? null,
              remoteUrl: current?.remoteUrl ?? null,
              taskId: update.taskId,
              ...(current?.envFilesDelivered === undefined
                ? {}
                : { envFilesDelivered: current.envFilesDelivered }),
              ...(current?.envRef === undefined ? {} : { envRef: current.envRef }),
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
        const result = yield* runGit(gitCwd, [
          "ls-remote",
          "origin",
          `refs/heads/${branch}`,
          "refs/heads/claude/*",
        ]).pipe(Effect.orElseSucceed(() => ({ exitCode: -1, stdout: "" })));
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
          known?.nativeThreadRef?.nativeId ?? turnInput.appThread.providerCloud?.taskId ?? null;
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
          yield* emitProviderCloudState(turnInput, { taskId, status: "failed" });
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
        yield* emitProviderCloudState(turnInput, {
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
        turn?: ActiveClaudeCloudTurn,
      ) {
        const args = buildClaudeCloudFollowUpArgs({ prompt: promptText, taskId });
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
        if (turn) turn.child = child;
        // The prompt travels as an argument; stdin only needs closing so the CLI never waits on it.
        yield* Stream.run(Stream.empty, child.stdin).pipe(Effect.ignore);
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

      const startTurn: ProviderAdapter.ProviderAdapterSessionRuntime["startTurn"] = Effect.fn(
        "ClaudeCloudAdapterV2.startTurn",
      )(function* (turnInput) {
        const startedAt = yield* DateTime.now;
        const reattach = isCloudReattachTurn(turnInput.appThread);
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
          turnInput,
          providerTurn,
          child: null,
          ptyProcess: null,
          interrupted: false,
          terminalEmitted: false,
          // A restart's second pass over this turn must not reuse the first pass's item positions.
          nextItemOrdinal: Math.max(1, turnInput.providerTurnOrdinal) * 100 + (reattach ? 51 : 1),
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
          (turnInput.providerThread.nativeThreadRef?.nativeId ?? providerCloud?.taskId ?? null) ===
            null && providerCloud?.branch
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

        const emitAssistantNote = Effect.fnUntraced(function* (text: string, kind = "status") {
          const at = yield* DateTime.now;
          const nativeItemId = `${providerTurn.id}:${kind}:${turn.nextItemOrdinal}`;
          const ordinal = turn.nextItemOrdinal++;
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

        const statusTextFor = (taskId: string) => {
          const url = claudeCloudSessionUrl(taskId);
          const where = url === null ? "claude.ai" : `[claude.ai](${url})`;
          return `Claude Code cloud is working on this. Follow it live on ${where}. Its commits show up here when it pushes them.`;
        };

        const reattachTextFor = (taskId: string) => {
          const remoteUrl = claudeCloudSessionUrl(taskId);
          const link = remoteUrl !== null ? ` [Open on claude.ai](${remoteUrl}).` : "";
          const watched = branch === null ? "origin" : branch;
          return [
            `CT3 Code restarted. Claude Code cloud keeps running without it, so CT3 Code is watching ${watched} on origin again.${link}`,
            "",
            `When the work lands, CT3 Code posts the commits and diffstat here. If nothing is pushed, choose Refresh / Mark done. Read the full reply on claude.ai or locally with \`claude --teleport ${taskId}\`.`,
          ].join("\n");
        };

        const completionTextFor = (summary: CloudBranchSummary | null, taskId: string | null) => {
          const remoteUrl = claudeCloudSessionUrl(taskId);
          const where = [
            remoteUrl !== null ? `[claude.ai](${remoteUrl})` : "claude.ai",
            taskId !== null ? `\`claude --teleport ${taskId}\`` : null,
          ]
            .filter((part) => part !== null)
            .join(" or ");
          return [
            summary === null
              ? "Claude Code cloud finished this turn without pushing new commits."
              : formatCloudBranchSummary(summary),
            "",
            `Read the full reply on ${where}.`,
          ].join("\n");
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
          yield* emitProviderCloudState(turnInput, { taskId, status: "running" });
        });

        const watchForBranchPush = Effect.fnUntraced(function* () {
          const completion = yield* Deferred.make<CloudWatchOutcome>();
          activeCloudWatches.set(turnInput.threadId, completion);
          if (pendingCloudCompletions.delete(turnInput.threadId)) {
            Deferred.doneUnsafe(completion, Exit.succeed("completed"));
          }
          return yield* Effect.gen(function* () {
            if (branch === null) {
              return { outcome: yield* Deferred.await(completion), baseline: noRefs };
            }
            const remote = yield* lsRemoteRefs(turnCwd, branch);
            const baseline = reattach
              ? yield* cloudReattachBaseline(runGitSafe, { cwd: turnCwd, branch, remote })
              : remote;
            // After a restart the branch may already have moved, so look before the first wait.
            if (reattach && cloudBranchAdvanced({ baseline, next: remote, branch })) {
              return { outcome: "completed" as const, baseline };
            }
            while (true) {
              const outcome = yield* Effect.raceFirst(
                Deferred.await(completion),
                Effect.sleep(Duration.millis(pollIntervalMs)).pipe(Effect.as("poll" as const)),
              );
              if (outcome !== "poll") return { outcome, baseline };
              const next = yield* lsRemoteRefs(turnCwd, branch);
              if (cloudBranchAdvanced({ baseline, next, branch })) {
                return { outcome: "completed" as const, baseline };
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
          yield* runGit(top, ["fetch", "origin", branch]).pipe(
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
          const worktreePath = path.join(top, ".t3-cloud-worktrees", stamp);
          yield* runGit(top, [
            "worktree",
            "add",
            "--no-checkout",
            "--detach",
            worktreePath,
            "FETCH_HEAD",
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
            const process = yield* ptyAdapter.spawn({
              shell: ptyBinaryPath,
              args: ["--cloud", promptText],
              cwd: worktreePath,
              cols: 120,
              rows: 30,
              env: processEnvironment,
            });
            turn.ptyProcess = process;
            const exited = yield* Deferred.make<PtyAdapter.PtyExitEvent>();
            let output = "";
            const unsubscribeData = process.onData((chunk) => {
              output += chunk;
            });
            const unsubscribeExit = process.onExit((event) => {
              Deferred.doneUnsafe(exited, Exit.succeed(event));
            });
            const waited = yield* Deferred.await(exited).pipe(
              Effect.timeoutOption(Duration.millis(firstTurnTimeoutMs)),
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
            yield* emitAssistantNote(statusTextFor(parsed.sessionId));
            return parsed.sessionId;
          }).pipe(Effect.ensuring(cleanupWorktree));
        });

        const spawnFollowUp = Effect.fnUntraced(function* (taskId: string) {
          const parsed = yield* sendCloudMessage(taskId, promptText, turnCwd, turn);
          const sessionId = parsed.sessionId ?? taskId;
          yield* recordTask(sessionId);
          yield* emitAssistantNote(statusTextFor(sessionId));
        });

        const postCompletionNote = Effect.fnUntraced(function* (
          baseline: ReadonlyMap<string, string>,
        ) {
          const known = providerThreads.get(turnInput.providerThread.id);
          const taskId =
            known?.nativeThreadRef?.nativeId ?? turnInput.appThread.providerCloud?.taskId ?? null;
          const summary =
            branch === null
              ? null
              : yield* gatherCloudBranchSummary(runGitSafe, {
                  cwd: turnCwd,
                  branch,
                  baseline,
                  next: yield* lsRemoteRefs(turnCwd, branch),
                });
          yield* emitAssistantNote(completionTextFor(summary, taskId), "result");
        });

        const runTurn = Effect.gen(function* () {
          const knownTaskId =
            turnInput.providerThread.nativeThreadRef?.nativeId ??
            turnInput.appThread.providerCloud?.taskId ??
            undefined;
          if (reattach && knownTaskId !== undefined) {
            yield* recordTask(knownTaskId);
            yield* emitAssistantNote(reattachTextFor(knownTaskId), "reattach");
          } else if (knownTaskId === undefined) {
            yield* spawnFirstTurn();
          } else {
            yield* spawnFollowUp(knownTaskId);
          }
          if (turn.interrupted) {
            yield* finishTurn(turn, { status: "interrupted" });
            return;
          }
          const watched = yield* watchForBranchPush();
          if (turn.interrupted || watched.outcome === "interrupted") {
            yield* finishTurn(turn, { status: "interrupted" });
          } else {
            yield* postCompletionNote(watched.baseline).pipe(Effect.ignoreCause({ log: true }));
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
        }),
        interruptTurn: Effect.fn("ClaudeCloudAdapterV2.interruptTurn")(function* (interruptInput) {
          const active = activeTurns.get(interruptInput.providerTurnId);
          if (active === undefined) return;
          active.interrupted = true;
          active.ptyProcess?.kill();
          const child = active.child;
          if (child !== null) {
            yield* child.kill().pipe(Effect.ignoreCause({ log: true }));
          }
          const watch = activeCloudWatches.get(active.turnInput.threadId);
          if (watch !== undefined) {
            Deferred.doneUnsafe(watch, Exit.succeed("interrupted"));
          }
        }),
        respondToRuntimeRequest: Effect.fn("ClaudeCloudAdapterV2.respondToRuntimeRequest")(
          function* (responseInput) {
            return yield* new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
              driver: CLAUDE_CLOUD_DRIVER_KIND,
              requestId: responseInput.requestId,
              cause: protocolError(
                "Claude cloud does not support approvals or runtime requests; the cloud task runs without them.",
              ),
            });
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
