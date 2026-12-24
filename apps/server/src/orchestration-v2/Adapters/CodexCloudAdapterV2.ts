import type {
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { CodexSettings } from "@t3tools/contracts/settings";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  makeProviderFailure,
  makeProviderFailureTurnItem,
} from "@t3tools/provider-core/server/failure";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import {
  mergeProviderInstanceEnvironment,
  withVendorCliInstallPath,
} from "@t3tools/provider-core/server/instanceEnvironment";
import type { ProviderAdapterDriverCreateInput } from "@t3tools/provider-core/server/adapterDriver";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { codexExecLaunchArgs, resolveCodexLaunchArgs } from "../../provider/codexLaunchArgs.ts";
import {
  type CloudBranchSummary,
  type CloudRunGit,
  cloudBranchAdvanced,
  cloudReattachBaseline,
  formatCloudBranchSummary,
  gatherCloudBranchSummary,
  isCloudReattachTurn,
  needsCloudCheckout,
  ownCloudTaskId,
  noGitResult,
  parseLsRemoteRefs,
} from "./ClaudeCloudAdapterV2.ts";
import { awaitStopInCloud, stopInCloud } from "./cloudRemoteStops.ts";
import { cloudPushedFilesFields, makeCloudToolItemEmitter } from "./cloudTurnItems.ts";
import { attachCodexCloudTerminal, type CodexCloudTerminal } from "./CodexCloudTerminal.ts";
import {
  cloudEnvDecryptStepForRef,
  confirmPendingEnvDelivery,
} from "../../peer/handoff/CloudEnvRelay.ts";

export const CODEX_CLOUD_DRIVER_KIND = ProviderDriverKind.make("codex-cloud");
export const CODEX_CLOUD_PARENT_DRIVER = ProviderDriverKind.make("codex");

const CodexCloudProviderCapabilitiesV2 = {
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

const CodexCloudExecLine = Schema.Struct({
  type: Schema.String,
  thread_id: Schema.optionalKey(Schema.String),
  turn_id: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.Struct({ message: Schema.String })),
  item: Schema.optionalKey(
    Schema.Struct({
      id: Schema.optionalKey(Schema.String),
      type: Schema.optionalKey(Schema.String),
      text: Schema.optionalKey(Schema.String),
      phase: Schema.optionalKey(Schema.String),
    }),
  ),
});
const decodeCodexCloudExecLine = Schema.decodeUnknownOption(CodexCloudExecLine);

export type CodexCloudExecEvent =
  | { readonly type: "thread.started"; readonly threadId: string }
  | { readonly type: "turn.started"; readonly turnId?: string }
  | {
      readonly type: "agent_message";
      readonly itemId?: string;
      readonly text: string;
      readonly phase?: "commentary" | "partial_answer" | "final_answer";
    }
  | { readonly type: "turn.completed" }
  | { readonly type: "error"; readonly message?: string }
  | { readonly type: "unknown" };

export function parseCodexCloudExecLine(line: string): CodexCloudExecEvent {
  const trimmed = line.trim();
  if (trimmed.length === 0) return { type: "unknown" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    return { type: "unknown" };
  }
  const decoded = Option.getOrUndefined(decodeCodexCloudExecLine(parsed));
  if (decoded === undefined) return { type: "unknown" };
  switch (decoded.type) {
    case "thread.started":
      return decoded.thread_id
        ? { type: "thread.started", threadId: decoded.thread_id }
        : { type: "unknown" };
    case "turn.started":
      return decoded.turn_id
        ? { type: "turn.started", turnId: decoded.turn_id }
        : { type: "turn.started" };
    case "turn.completed":
      return { type: "turn.completed" };
    case "turn.failed":
      return {
        type: "error",
        message: decoded.error?.message ?? decoded.message ?? "Codex cloud turn failed.",
      };
    case "error":
      return decoded.message ? { type: "error", message: decoded.message } : { type: "error" };
    case "item.completed": {
      const item = decoded.item;
      if (item?.type === "agent_message" && typeof item.text === "string") {
        const phase =
          item.phase === "commentary" ||
          item.phase === "partial_answer" ||
          item.phase === "final_answer"
            ? item.phase
            : undefined;
        return {
          type: "agent_message",
          ...(item.id ? { itemId: item.id } : {}),
          text: item.text,
          ...(phase ? { phase } : {}),
        };
      }
      return { type: "unknown" };
    }
    default:
      return { type: "unknown" };
  }
}

export function buildCodexCloudExecArgs(input: {
  readonly taskId?: string | null | undefined;
  readonly model?: string | null | undefined;
  readonly launchArgs?: string | undefined;
  readonly environmentId?: string | undefined;
}): ReadonlyArray<string> {
  const filtered = codexExecLaunchArgs(input.launchArgs);
  if (input.taskId) {
    return ["exec", "resume", input.taskId, ...filtered, "--cloud", "--json", "-"];
  }
  const modelArgs =
    input.model !== undefined && input.model !== null && input.model.trim().length > 0
      ? ["--model", input.model]
      : [];
  const environmentId = input.environmentId?.trim();
  return [
    "exec",
    ...filtered,
    "--cloud",
    "--json",
    ...(environmentId ? ["--env", environmentId] : []),
    ...modelArgs,
    "-",
  ];
}

export function codexCloudOpeningPreamble(branch: string, envStep?: string | null): string {
  return [
    "CT3 Code started this session in Codex cloud.",
    `Before doing anything else, run: git fetch origin ${branch} && git checkout -b ${branch} FETCH_HEAD`,
    ...(envStep ? [envStep] : []),
    `When you are done, commit your changes and push them to ${branch} on origin.`,
    "",
    "Your task:",
    "",
  ].join("\n");
}

/** How often a re-attached Codex cloud turn asks origin whether its branch moved. */
const CODEX_CLOUD_POLL_MS = 15_000;

const activeCloudWatches = new Map<string, Deferred.Deferred<"completed" | "interrupted">>();

/**
 * Completes a re-attached Codex cloud turn in this process, as the branch watcher would. Only a
 * turn watching after a restart listens; a live `codex exec` turn ends when its stream does.
 */
export function signalCodexCloudTurnComplete(threadId: string): boolean {
  const watch = activeCloudWatches.get(threadId);
  if (watch === undefined) return false;
  Deferred.doneUnsafe(watch, Exit.succeed("completed"));
  return true;
}

export interface CodexCloudAdapterV2Options {
  /** Branch-watch poll cadence after a restart; the production default is 15 seconds. */
  readonly pollIntervalMs?: number;
}

const noRefs: ReadonlyMap<string, string> = new Map();

interface ActiveCloudTurn {
  turnBaseSha?: string | undefined;
  resultSha?: string | undefined;
  readonly turnInput: ProviderAdapter.ProviderAdapterTurnInput;
  readonly control: Effect.Effect<CodexCloudTerminal, ProviderAdapter.ProviderAdapterProtocolError>;
  remoteFinished: boolean;
  readonly providerTurn: OrchestrationV2ProviderTurn;
  child: ChildProcessSpawner.ChildProcessHandle | null;
  interrupted: boolean;
  terminalEmitted: boolean;
  nextItemOrdinal: number;
}

export type CodexCloudAdapterV2DriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | IdAllocator.IdAllocatorV2;

export const createCodexCloudAdapterV2 = Effect.fn("CodexCloudAdapterV2.create")(function* (
  input: ProviderAdapterDriverCreateInput<CodexSettings>,
  options?: CodexCloudAdapterV2Options,
) {
  const pty = Option.getOrUndefined(yield* Effect.serviceOption(PtyAdapter.PtyAdapter));
  const capabilities = {
    ...CodexCloudProviderCapabilitiesV2,
    turns: { ...CodexCloudProviderCapabilitiesV2.turns, supportsActiveSteering: pty !== undefined },
  };
  const pollIntervalMs = options?.pollIntervalMs ?? CODEX_CLOUD_POLL_MS;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const hostEnvironment = yield* HostProcess.Environment;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const binaryPath = expandHomePath(input.config.binaryPath || "codex", homeDirectory);
  const launchArgs = resolveCodexLaunchArgs(input.config.launchArgs, hostEnvironment);
  const baseEnvironment = yield* withVendorCliInstallPath(
    yield* mergeProviderInstanceEnvironment(input.environment, hostEnvironment),
  );
  const homePath = input.config.homePath.trim();
  const processEnvironment: NodeJS.ProcessEnv = {
    ...baseEnvironment,
    ...(homePath ? { CODEX_HOME: expandHomePath(homePath, homeDirectory) } : {}),
  };

  const protocolError = (detail: string) =>
    new ProviderAdapter.ProviderAdapterProtocolError({ driver: CODEX_CLOUD_DRIVER_KIND, detail });

  return ProviderAdapter.ProviderAdapter.of({
    instanceId: input.instanceId,
    driver: CODEX_CLOUD_DRIVER_KIND,
    getCapabilities: Effect.fn("CodexCloudAdapterV2.getCapabilities")(function () {
      return Effect.succeed(capabilities);
    }),
    planSelectionTransition: Effect.fn("CodexCloudAdapterV2.planSelectionTransition")(function () {
      return Effect.succeed(turnScopedSelectionTransition());
    }),
    openSession: Effect.fn("CodexCloudAdapterV2.openSession")(function* (sessionInput) {
      const scope = yield* Effect.scope;
      const now = yield* DateTime.now;
      const cwd = sessionInput.runtimePolicy.cwd ?? process.cwd();
      const sessionEntity: OrchestrationV2ProviderSession = {
        id: sessionInput.providerSessionId,
        driver: CODEX_CLOUD_DRIVER_KIND,
        providerInstanceId: input.instanceId,
        status: "ready",
        cwd,
        model: sessionInput.modelSelection.model,
        capabilities,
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
      const activeTurns = new Map<string, ActiveCloudTurn>();

      const emit = (event: ProviderAdapter.ProviderAdapterEvent) =>
        Queue.offer(events, event).pipe(Effect.asVoid);

      const providerRef = (nativeId: string, strength: "strong" | "weak") => ({
        driver: CODEX_CLOUD_DRIVER_KIND,
        nativeId,
        strength,
      });

      const emitProviderThread = Effect.fnUntraced(function* (
        providerThread: OrchestrationV2ProviderThread,
      ) {
        providerThreads.set(providerThread.id, providerThread);
        yield* emit({
          type: "provider_thread.updated",
          driver: CODEX_CLOUD_DRIVER_KIND,
          providerThread,
        });
      });

      const emitProviderCloudState = Effect.fnUntraced(function* (
        turn: ActiveCloudTurn,
        taskId: string | null,
        status: "running" | "completed" | "failed" | "disconnected",
      ) {
        const { turnInput } = turn;
        const current = turnInput.appThread.providerCloud;
        yield* emit({
          type: "app_thread.created",
          driver: CODEX_CLOUD_DRIVER_KIND,
          appThread: {
            ...turnInput.appThread,
            providerCloud: {
              ...current,
              runId: turnInput.runId,
              ...(turn.turnBaseSha ? { turnBaseSha: turn.turnBaseSha } : {}),
              ...(turn.resultSha ? { resultSha: turn.resultSha } : {}),
              providerDriver: CODEX_CLOUD_DRIVER_KIND,
              branch: current?.branch ?? null,
              remoteUrl: current?.remoteUrl ?? null,
              taskId:
                taskId ?? ownCloudTaskId(turnInput.appThread, CODEX_CLOUD_DRIVER_KIND) ?? null,
              status,
            },
          },
        });
      });

      const runGit = Effect.fnUntraced(function* (gitCwd: string, args: ReadonlyArray<string>) {
        const spawnCommand = yield* resolveSpawnCommand("git", args, {
          env: processEnvironment,
          extendEnv: true,
        });
        const child = yield* spawner.spawn(
          ChildProcess.make(spawnCommand.command, spawnCommand.args, {
            cwd: gitCwd,
            env: processEnvironment,
            extendEnv: true,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
            shell: spawnCommand.shell,
          }),
        );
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

      const ensureThread: ProviderAdapter.ProviderAdapterSessionRuntime["ensureThread"] = Effect.fn(
        "CodexCloudAdapterV2.ensureThread",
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
            driver: CODEX_CLOUD_DRIVER_KIND,
            nativeThreadId: nativeId,
            providerInstanceId: input.instanceId,
          }),
          driver: CODEX_CLOUD_DRIVER_KIND,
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

      const finishTurn = Effect.fnUntraced(function* (
        turn: ActiveCloudTurn,
        outcome:
          | { readonly status: "completed" }
          | { readonly status: "interrupted" }
          | { readonly status: "failed"; readonly message: string },
      ) {
        if (turn.terminalEmitted) return;
        turn.terminalEmitted = true;
        activeTurns.delete(turn.providerTurn.id);
        const completedAt = yield* DateTime.now;
        const turnInput = turn.turnInput;
        if (outcome.status === "failed") {
          const failure = makeProviderFailure({
            message: outcome.message,
            class: "unknown",
            retryable: true,
          });
          const failureItemOrdinal = turn.nextItemOrdinal++;
          yield* emit({
            type: "turn_item.updated",
            driver: CODEX_CLOUD_DRIVER_KIND,
            turnItem: makeProviderFailureTurnItem({
              driver: CODEX_CLOUD_DRIVER_KIND,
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
            driver: CODEX_CLOUD_DRIVER_KIND,
            threadId: turnInput.threadId,
            providerTurn: { ...turn.providerTurn, status: "failed", completedAt },
          });

          const taskId =
            providerThreads.get(turnInput.providerThread.id)?.nativeThreadRef?.nativeId ??
            ownCloudTaskId(turnInput.appThread, CODEX_CLOUD_DRIVER_KIND) ??
            null;
          yield* emitProviderCloudState(turn, taskId, "failed");
          yield* emit({
            type: "turn.terminal",
            driver: CODEX_CLOUD_DRIVER_KIND,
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
          driver: CODEX_CLOUD_DRIVER_KIND,
          threadId: turnInput.threadId,
          providerTurn: {
            ...turn.providerTurn,
            status: outcome.status === "interrupted" ? "interrupted" : "completed",
            completedAt,
          },
        });

        const known = providerThreads.get(turnInput.providerThread.id);
        if (known !== undefined) {
          yield* emitProviderThread({ ...known, status: "idle", updatedAt: completedAt });
        }
        const taskId =
          known?.nativeThreadRef?.nativeId ??
          ownCloudTaskId(turnInput.appThread, CODEX_CLOUD_DRIVER_KIND) ??
          null;
        if (outcome.status === "completed") {
          yield* emitProviderCloudState(turn, taskId, "completed");
        } else if (outcome.status === "interrupted") {
          yield* emitProviderCloudState(turn, taskId, "disconnected");
        }
        yield* emit({
          type: "turn.terminal",
          driver: CODEX_CLOUD_DRIVER_KIND,
          providerThreadId: turnInput.providerThread.id,
          providerTurnId: turn.providerTurn.id,
          runOrdinal: turnInput.runOrdinal,
          status: outcome.status === "interrupted" ? "interrupted" : "completed",
          failure: null,
          threadDisposition: "reusable",
        });
      });

      // exec owns the structured stream. Only attach the interactive client on demand, since
      // exec resume refuses a second message while the native turn is running.
      const attachTerminal = Effect.fnUntraced(function* (
        turnInput: ProviderAdapter.ProviderAdapterTurnInput,
      ) {
        const id =
          providerThreads.get(turnInput.providerThread.id)?.nativeThreadRef?.nativeId ??
          ownCloudTaskId(turnInput.appThread, CODEX_CLOUD_DRIVER_KIND);
        if (!id || !pty) {
          return yield* protocolError(
            "Codex cloud is not ready for steering. Queue the message instead.",
          );
        }
        const command = yield* resolveSpawnCommand(binaryPath, ["resume", "--cloud", id], {
          env: processEnvironment,
          extendEnv: true,
        });
        if (command.shell) {
          return yield* protocolError("Steering requires the native Codex executable.");
        }
        return yield* attachCodexCloudTerminal({
          pty,
          shell: command.command,
          args: command.args,
          cwd: turnInput.runtimePolicy.cwd ?? cwd,
          env: processEnvironment,
        }).pipe(Effect.mapError(() => protocolError("Could not attach the Codex cloud terminal.")));
      });

      /**
       * Ends the turn in the cloud. Killing `codex exec` only stops listening: the agent works on,
       * and Codex refuses the next message until it is done.
       */
      const stopRemoteTurn = Effect.fn("CodexCloudAdapterV2.stopRemoteTurn")(
        function* (turnInput: ProviderAdapter.ProviderAdapterTurnInput) {
          const terminal = yield* attachTerminal(turnInput);
          if (!(yield* terminal.waitFor((screen) => screen.loaded, "45 seconds"))) return;
          // The history draws before the status line does.
          if (!(yield* terminal.waitFor((screen) => screen.working, "8 seconds"))) return;
          for (let attempt = 0; attempt < 3; attempt++) {
            yield* terminal.pressEscape;
            if (yield* terminal.waitFor((screen) => screen.loaded && !screen.working, "5 seconds"))
              return;
          }
          yield* Effect.logWarning("Codex cloud did not confirm that the turn stopped", {
            threadId: turnInput.threadId,
          });
        },
        Effect.scoped,
        Effect.ignoreCause({ log: true }),
      );

      const startTurn: ProviderAdapter.ProviderAdapterSessionRuntime["startTurn"] = Effect.fn(
        "CodexCloudAdapterV2.startTurn",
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
            driver: CODEX_CLOUD_DRIVER_KIND,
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
        const turnScope = yield* Scope.fork(scope, "sequential");
        const control = yield* Effect.cached(
          attachTerminal(turnInput).pipe(Scope.provide(turnScope)),
        );
        const turn: ActiveCloudTurn = {
          control,
          remoteFinished: false,
          turnBaseSha,
          turnInput,
          providerTurn,
          child: null,
          interrupted: false,
          terminalEmitted: false,
          // A restart's second pass over this turn must not reuse the first pass's item positions.
          nextItemOrdinal: Math.max(1, turnInput.providerTurnOrdinal) * 100 + (reattach ? 51 : 1),
        };
        activeTurns.set(providerTurn.id, turn);
        yield* emit({
          type: "provider_turn.updated",
          driver: CODEX_CLOUD_DRIVER_KIND,
          threadId: turnInput.threadId,
          providerTurn,
        });
        yield* emitProviderThread({
          ...turnInput.providerThread,
          providerSessionId: sessionInput.providerSessionId,
          status: "active",
          updatedAt: startedAt,
        });

        const taskId =
          turnInput.providerThread.nativeThreadRef?.nativeId ??
          ownCloudTaskId(turnInput.appThread, CODEX_CLOUD_DRIVER_KIND) ??
          undefined;
        const args = buildCodexCloudExecArgs({
          taskId,
          model: turnInput.modelSelection.model,
          launchArgs,
          environmentId: processEnvironment.CT3_CODEX_CLOUD_ENV,
        });
        const providerCloud = turnInput.appThread.providerCloud;
        // The opening preamble (code checkout, env key) goes to the provider only; the stored
        // message stays exactly what the user typed.
        const openingPreamble =
          needsCloudCheckout(turnInput.appThread, CODEX_CLOUD_DRIVER_KIND) && providerCloud?.branch
            ? codexCloudOpeningPreamble(
                providerCloud.branch,
                cloudEnvDecryptStepForRef(providerCloud.envRef),
              )
            : "";
        const promptText =
          openingPreamble +
          (turnInput.message.text.trim().length > 0
            ? turnInput.message.text
            : "Continue where you left off.");

        const emitAssistantItem = Effect.fnUntraced(function* (
          text: string,
          nativeIdOverride?: string,
          phase?: "commentary" | "partial_answer" | "final_answer",
        ) {
          const at = yield* DateTime.now;
          const nativeItemId =
            nativeIdOverride ?? `${providerTurn.id}:item:${turn.nextItemOrdinal}`;
          const ordinal = turn.nextItemOrdinal++;
          const nodeId = idAllocator.derive.nodeFromProviderItem({
            driver: CODEX_CLOUD_DRIVER_KIND,
            nativeItemId,
          });
          const messageId = idAllocator.derive.messageFromProviderItem({
            driver: CODEX_CLOUD_DRIVER_KIND,
            nativeItemId,
          });
          yield* emit({
            type: "node.updated",
            driver: CODEX_CLOUD_DRIVER_KIND,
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
            driver: CODEX_CLOUD_DRIVER_KIND,
            turnItem: {
              id: idAllocator.derive.turnItemFromProviderItem({
                driver: CODEX_CLOUD_DRIVER_KIND,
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
              ...(phase ? { phase } : {}),
              messageId,
              text,
              streaming: false,
            },
          });
          yield* emit({
            type: "message.updated",
            driver: CODEX_CLOUD_DRIVER_KIND,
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
          driver: CODEX_CLOUD_DRIVER_KIND,
          idAllocator,
          turnInput,
          providerTurn,
          emit,
        });
        const emitPushedFiles = Effect.fnUntraced(function* (summary: CloudBranchSummary | null) {
          const fields = summary === null ? null : cloudPushedFilesFields(summary.files);
          if (fields === null) return;
          yield* emitToolItem({
            nativeItemId: `${providerTurn.id}:pushed`,
            ordinal: turn.nextItemOrdinal++,
            done: true,
            failed: false,
            fields,
          });
        });

        let sawReply = false;
        const handleLine = Effect.fnUntraced(function* (line: string) {
          const event = parseCodexCloudExecLine(line);
          switch (event.type) {
            case "thread.started": {
              const known = providerThreads.get(turnInput.providerThread.id);
              const updated: OrchestrationV2ProviderThread = {
                ...(known ?? turnInput.providerThread),
                nativeThreadRef: providerRef(event.threadId, "strong"),
                status: "active",
                updatedAt: yield* DateTime.now,
              };
              yield* emitProviderThread(updated);
              yield* emitProviderCloudState(turn, event.threadId, "running");
              return;
            }
            case "agent_message": {
              sawReply = true;
              yield* emitAssistantItem(event.text, event.itemId, event.phase);
              // The opening prompt asks the agent to reply "env ok" once the env files are
              // extracted; that confirms delivery, so the encrypted ref is deleted right away.
              if (event.text.toLowerCase().includes("env ok")) {
                yield* confirmPendingEnvDelivery({
                  threadId: turnInput.threadId,
                  ref: turnInput.appThread.providerCloud?.envRef,
                }).pipe(Effect.ignoreCause({ log: true }));
              }
              return;
            }
            case "error":
              return yield* finishTurn(turn, {
                status: "failed",
                message: event.message ?? "Codex cloud reported an error.",
              });
            default:
              return;
          }
        });

        /** Waits for the session's screen to show the turn ended, and returns its last answer. */
        const readFinishedScreen = Effect.gen(function* () {
          const terminal = yield* control;
          if (!(yield* terminal.waitFor((screen) => screen.loaded, "45 seconds"))) return null;
          // The history draws before the status line does, so one idle look is not enough.
          let idle = 0;
          while (idle < 5) {
            if (terminal.exited()) return null;
            const screen = yield* terminal.read;
            idle = screen.loaded && !screen.working && screen.reply !== "" ? idle + 1 : 0;
            yield* Effect.sleep(Duration.millis(Math.min(1_000, pollIntervalMs)));
          }
          return (yield* terminal.read).reply;
        }).pipe(Effect.orElseSucceed(() => null));

        // `codex exec` is the only structured stream and it ended with the old server, so a
        // re-attached turn follows the session's screen, or its branch when that cannot open.
        const runReattached = Effect.gen(function* () {
          const reattachedTaskId = taskId ?? null;
          const branch = providerCloud?.branch ?? null;
          const turnCwd = turnInput.runtimePolicy.cwd ?? cwd;
          yield* emitProviderCloudState(turn, reattachedTaskId, "running");
          yield* emitAssistantItem(
            [
              "CT3 Code restarted. Codex cloud kept working on this turn, and its answer appears here when it finishes.",
            ].join("\n"),
            `${providerTurn.id}:reattach:${turn.nextItemOrdinal}`,
          );
          const completion = yield* Deferred.make<"completed" | "interrupted">();
          activeCloudWatches.set(turnInput.threadId, completion);
          let reply = "";
          const screenEnded = yield* readFinishedScreen.pipe(
            Effect.tap((answer) =>
              Effect.sync(() => {
                reply = answer ?? "";
              }),
            ),
            Effect.map((answer) => answer !== null),
            Effect.forkIn(turnScope),
          );
          const watched = yield* Effect.gen(function* () {
            const remote = branch === null ? noRefs : yield* lsRemoteRefs(turnCwd, branch);
            const baseline =
              branch === null
                ? noRefs
                : turnBaseSha
                  ? new Map([[`refs/heads/${branch}`, turnBaseSha]])
                  : yield* cloudReattachBaseline(runGitSafe, { cwd: turnCwd, branch, remote });
            const ended = yield* Effect.raceFirst(
              Fiber.join(screenEnded).pipe(
                Effect.map((read) => (read ? ("completed" as const) : ("unreadable" as const))),
              ),
              Deferred.await(completion),
            );
            if (ended !== "unreadable") return { outcome: ended, baseline };
            if (branch === null) return { outcome: yield* Deferred.await(completion), baseline };
            // The branch may already have moved while the server was down.
            if (cloudBranchAdvanced({ baseline, next: remote, branch })) {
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
          if (turn.interrupted || watched.outcome === "interrupted") {
            return yield* finishTurn(turn, { status: "interrupted" });
          }
          yield* Effect.gen(function* () {
            const summary =
              branch === null
                ? null
                : yield* gatherCloudBranchSummary(runGitSafe, {
                    cwd: turnCwd,
                    branch,
                    baseline: watched.baseline,
                    next: yield* lsRemoteRefs(turnCwd, branch),
                  });
            turn.resultSha = summary?.head;
            yield* emitPushedFiles(summary);
            yield* emitAssistantItem(
              reply !== ""
                ? reply
                : summary === null
                  ? "Codex cloud finished this turn without pushing new commits."
                  : formatCloudBranchSummary(summary),
              `${providerTurn.id}:result:${turn.nextItemOrdinal}`,
            );
          }).pipe(Effect.ignoreCause({ log: true }));
          yield* finishTurn(turn, { status: "completed" });
        }).pipe(
          Effect.provideService(Scope.Scope, turnScope),
          Effect.catchCause(() =>
            turn.interrupted
              ? finishTurn(turn, { status: "interrupted" })
              : finishTurn(turn, {
                  status: "failed",
                  message: "Codex cloud could not be watched after the restart.",
                }),
          ),
          Effect.ensuring(Scope.close(turnScope, Exit.void)),
        );

        const runTurn = Effect.gen(function* () {
          yield* awaitStopInCloud(turnInput.threadId);
          if (turn.interrupted) return yield* finishTurn(turn, { status: "interrupted" });
          const spawnCommand = yield* resolveSpawnCommand(binaryPath, args, {
            env: processEnvironment,
            extendEnv: true,
          });
          const child = yield* spawner.spawn(
            ChildProcess.make(spawnCommand.command, spawnCommand.args, {
              cwd: turnInput.runtimePolicy.cwd ?? cwd,
              env: processEnvironment,
              extendEnv: true,
              stdin: "pipe",
              stdout: "pipe",
              stderr: "pipe",
              shell: spawnCommand.shell,
            }),
          );
          turn.child = child;
          // `codex exec --cloud --json -` reads the prompt from stdin and hangs while it stays
          // open, so the prompt stream runs to completion here, closing stdin right away.
          yield* Stream.run(Stream.make(new TextEncoder().encode(promptText)), child.stdin).pipe(
            Effect.ignore,
          );
          let sawTurnCompleted = false;
          let failureMessage: string | undefined;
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
            Stream.splitLines,
            Stream.runForEach((line) =>
              Effect.gen(function* () {
                const event = parseCodexCloudExecLine(line);
                if (event.type === "turn.completed") {
                  sawTurnCompleted = true;
                  turn.remoteFinished = true;
                }
                if (event.type === "error") failureMessage = event.message;
                yield* handleLine(line);
              }),
            ),
            Effect.ignoreCause({ log: true }),
          );
          yield* Effect.all([readStdout, drainStderr], { concurrency: "unbounded" });
          const exitCode = yield* child.exitCode.pipe(Effect.orElseSucceed(() => -1));
          if (turn.interrupted) {
            yield* finishTurn(turn, { status: "interrupted" });
          } else if (failureMessage !== undefined) {
            yield* finishTurn(turn, { status: "failed", message: failureMessage });
          } else if (!sawTurnCompleted) {
            const detail = stderrTail.trim();
            yield* finishTurn(turn, {
              status: "failed",
              message: detail
                ? `Codex cloud exited with code ${exitCode}: ${detail}`
                : `Codex cloud exited with code ${exitCode} before completing the turn.`,
            });
          } else {
            const branch = providerCloud?.branch;
            if (branch && turnBaseSha) {
              const turnCwd = turnInput.runtimePolicy.cwd ?? cwd;
              const summary = yield* gatherCloudBranchSummary(runGitSafe, {
                cwd: turnCwd,
                branch,
                baseline: new Map([[`refs/heads/${branch}`, turnBaseSha]]),
                next: yield* lsRemoteRefs(turnCwd, branch),
              });
              turn.resultSha = summary?.head;
              yield* emitPushedFiles(summary);
              // The agent's own reply is the turn's answer; this note only stands in for one.
              if (!sawReply) {
                yield* emitAssistantItem(
                  summary
                    ? formatCloudBranchSummary(summary)
                    : `Codex cloud finished without a reply or a new push to \`${branch}\`.`,
                  `${providerTurn.id}:result:${turn.nextItemOrdinal}`,
                );
              }
            }
            yield* finishTurn(turn, { status: "completed" });
          }
        }).pipe(
          Effect.provideService(Scope.Scope, turnScope),
          Effect.catchCause(() =>
            turn.interrupted
              ? finishTurn(turn, { status: "interrupted" })
              : finishTurn(turn, {
                  status: "failed",
                  message: "Codex cloud failed to run.",
                }),
          ),
          Effect.ensuring(Scope.close(turnScope, Exit.void)),
        );
        yield* (reattach && taskId !== undefined ? runReattached : runTurn).pipe(
          Effect.forkIn(scope),
        );
      });

      yield* emit({
        type: "provider_session.updated",
        driver: CODEX_CLOUD_DRIVER_KIND,
        providerSession: sessionEntity,
      });

      return {
        instanceId: input.instanceId,
        driver: CODEX_CLOUD_DRIVER_KIND,
        providerSessionId: sessionInput.providerSessionId,
        providerSession: sessionEntity,
        canResumeAfterRestart: true,
        events: Stream.fromQueue(events),
        ensureThread,
        resumeThread: Effect.fn("CodexCloudAdapterV2.resumeThread")((resumeInput) =>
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
        steerTurn: Effect.fn("CodexCloudAdapterV2.steerTurn")(function* (steerInput) {
          const turn = activeTurns.get(steerInput.providerTurnId);
          if (
            !turn ||
            turn.turnInput.runId !== steerInput.runId ||
            turn.turnInput.threadId !== steerInput.threadId ||
            turn.interrupted ||
            turn.remoteFinished
          )
            return yield* protocolError("This Codex cloud turn is no longer accepting input.");
          const text = steerInput.message.text;
          if (
            !text.trim() ||
            steerInput.message.attachments.length ||
            text.trimStart().startsWith("/")
          )
            return yield* protocolError("Codex cloud steering requires a plain text message.");
          const terminal = yield* turn.control;
          if (!(yield* terminal.waitFor((screen) => screen.working, "20 seconds"))) {
            return yield* protocolError(
              "Codex did not confirm an active cloud turn. Queue the message instead.",
            );
          }
          if (turn.interrupted || turn.remoteFinished || turn.terminalEmitted)
            return yield* protocolError(
              "The Codex cloud turn ended before the message could be sent.",
            );
          if (!(yield* terminal.submit(text))) {
            return yield* protocolError(
              "Codex cloud did not take the message. Queue the message instead.",
            );
          }
        }),
        interruptTurn: Effect.fn("CodexCloudAdapterV2.interruptTurn")(function* (interruptInput) {
          const turn = activeTurns.get(interruptInput.providerTurnId);
          if (turn === undefined) return;
          turn.interrupted = true;
          const watch = activeCloudWatches.get(turn.turnInput.threadId);
          if (watch !== undefined) Deferred.doneUnsafe(watch, Exit.succeed("interrupted"));
          const child = turn.child;
          if (child !== null) {
            yield* child.kill().pipe(Effect.ignoreCause({ log: true }));
          }
          if (turn.remoteFinished) return;
          yield* stopInCloud(turn.turnInput.threadId, stopRemoteTurn(turn.turnInput));
        }),
        respondToRuntimeRequest: Effect.fn("CodexCloudAdapterV2.respondToRuntimeRequest")(
          function* (responseInput) {
            return yield* new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
              driver: CODEX_CLOUD_DRIVER_KIND,
              requestId: responseInput.requestId,
              cause: protocolError(
                "Codex cloud does not support approvals or runtime requests; the cloud task runs without them.",
              ),
            });
          },
        ),
        readThreadSnapshot: Effect.fn("CodexCloudAdapterV2.readThreadSnapshot")(
          function* (snapshotInput) {
            return yield* protocolError(
              `Codex cloud thread ${snapshotInput.providerThread.id} cannot be read back; its history lives in CT3 Code.`,
            );
          },
        ),
        rollbackThread: Effect.fn("CodexCloudAdapterV2.rollbackThread")(function* (rollbackInput) {
          return yield* new ProviderAdapter.ProviderAdapterRollbackThreadError({
            driver: CODEX_CLOUD_DRIVER_KIND,
            providerThreadId: rollbackInput.providerThread.id,
            cause: protocolError("Codex cloud threads cannot be rolled back."),
          });
        }),
        forkThread: Effect.fn("CodexCloudAdapterV2.forkThread")(function* (forkInput) {
          return yield* new ProviderAdapter.ProviderAdapterForkThreadError({
            driver: CODEX_CLOUD_DRIVER_KIND,
            providerThreadId: forkInput.sourceProviderThread.id,
            cause: protocolError("Codex cloud threads cannot be forked."),
          });
        }),
      } satisfies ProviderAdapter.ProviderAdapterSessionRuntime;
    }),
  });
});
