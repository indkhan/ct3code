import {
  CodexSettings,
  defaultInstanceIdForDriver,
  ProviderDriverKind,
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
import {
  mergeProviderInstanceEnvironment,
  withVendorCliInstallPath,
} from "@t3tools/provider-core/server/instanceEnvironment";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriverCreateInput,
} from "@t3tools/provider-core/server/adapterDriver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Exit from "effect/Exit";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { codexExecLaunchArgs, resolveCodexLaunchArgs } from "../../provider/codexLaunchArgs.ts";
import { confirmPendingEnvDelivery } from "../../peer/handoff/CloudEnvRelay.ts";

export const CODEX_CLOUD_DRIVER_KIND = ProviderDriverKind.make("codex-cloud");
export const CODEX_CLOUD_PARENT_DRIVER = ProviderDriverKind.make("codex");
export const CODEX_CLOUD_DEFAULT_INSTANCE_ID = defaultInstanceIdForDriver(CODEX_CLOUD_DRIVER_KIND);

export const CodexCloudProviderCapabilitiesV2 = {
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
    acceptsSyntheticUserContext: false,
    canGenerateSummaries: false,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: false,
    supportsFullThreadHandoff: false,
    maxRecommendedHandoffChars: null,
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
}): ReadonlyArray<string> {
  const filtered = codexExecLaunchArgs(input.launchArgs);
  const modelArgs =
    input.model !== undefined && input.model !== null && input.model.trim().length > 0
      ? ["--model", input.model]
      : [];
  return input.taskId
    ? ["exec", "resume", input.taskId, ...filtered, "--cloud", "--json", ...modelArgs, "-"]
    : ["exec", ...filtered, "--cloud", "--json", ...modelArgs, "-"];
}

export function codexCloudOpeningPreamble(branch: string, envStep?: string | null): string {
  return [
    "T3 Code started this session in Codex cloud.",
    `Before doing anything else, run: git fetch origin ${branch} && git checkout -b ${branch} FETCH_HEAD`,
    ...(envStep ? [envStep] : []),
    `When you are done, commit your changes and push them to ${branch} on origin.`,
    "",
    "Your task:",
    "",
  ].join("\n");
}

interface ActiveCloudTurn {
  readonly turnInput: ProviderAdapter.ProviderAdapterV2TurnInput;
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
) {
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

  return ProviderAdapter.ProviderAdapterV2.of({
    instanceId: input.instanceId,
    driver: CODEX_CLOUD_DRIVER_KIND,
    getCapabilities: Effect.fn("CodexCloudAdapterV2.getCapabilities")(function () {
      return Effect.succeed(CodexCloudProviderCapabilitiesV2);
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
        capabilities: CodexCloudProviderCapabilitiesV2,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      };
      const events = yield* Queue.unbounded<
        ProviderAdapter.ProviderAdapterV2Event,
        ProviderAdapter.ProviderAdapterV2Error | Cause.Done
      >();
      yield* Effect.addFinalizer(() => Queue.shutdown(events));
      const providerThreads = new Map<string, OrchestrationV2ProviderThread>();
      const activeTurns = new Map<string, ActiveCloudTurn>();

      const emit = (event: ProviderAdapter.ProviderAdapterV2Event) =>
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
        turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
        taskId: string | null,
        status: "running" | "completed" | "failed" | "disconnected",
      ) {
        const current = turnInput.appThread.providerCloud;
        yield* emit({
          type: "app_thread.created",
          driver: CODEX_CLOUD_DRIVER_KIND,
          appThread: {
            ...turnInput.appThread,
            providerCloud: {
              providerDriver: CODEX_CLOUD_DRIVER_KIND,
              branch: current?.branch ?? null,
              remoteUrl: current?.remoteUrl ?? null,
              taskId: taskId ?? current?.taskId ?? null,
              ...(current?.envFilesDelivered === undefined
                ? {}
                : { envFilesDelivered: current.envFilesDelivered }),
              ...(current?.envRef === undefined ? {} : { envRef: current.envRef }),
              status,
            },
          },
        });
      });

      const ensureThread: ProviderAdapter.ProviderAdapterV2SessionRuntime["ensureThread"] =
        Effect.fn("CodexCloudAdapterV2.ensureThread")(function* (ensureInput) {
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
          const taskId =
            providerThreads.get(turnInput.providerThread.id)?.nativeThreadRef?.nativeId ??
            turnInput.appThread.providerCloud?.taskId ??
            null;
          yield* emitProviderCloudState(turnInput, taskId, "failed");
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
        const known = providerThreads.get(turnInput.providerThread.id);
        if (known !== undefined) {
          yield* emitProviderThread({ ...known, status: "idle", updatedAt: completedAt });
        }
        const taskId =
          known?.nativeThreadRef?.nativeId ?? turnInput.appThread.providerCloud?.taskId ?? null;
        if (outcome.status === "completed") {
          yield* emitProviderCloudState(turnInput, taskId, "completed");
        } else if (outcome.status === "interrupted") {
          yield* emitProviderCloudState(turnInput, taskId, "disconnected");
        }
      });

      const startTurn: ProviderAdapter.ProviderAdapterV2SessionRuntime["startTurn"] = Effect.fn(
        "CodexCloudAdapterV2.startTurn",
      )(function* (turnInput) {
        const startedAt = yield* DateTime.now;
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
        const turn: ActiveCloudTurn = {
          turnInput,
          providerTurn,
          child: null,
          interrupted: false,
          terminalEmitted: false,
          nextItemOrdinal: Math.max(1, turnInput.providerTurnOrdinal) * 100 + 1,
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
          turnInput.appThread.providerCloud?.taskId ??
          undefined;
        const args = buildCodexCloudExecArgs({
          taskId,
          model: turnInput.modelSelection.model,
          launchArgs,
        });
        const promptText =
          turnInput.message.text.trim().length > 0
            ? turnInput.message.text
            : "Continue where you left off.";
        const turnScope = yield* Scope.fork(scope, "sequential");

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
              yield* emitProviderCloudState(turnInput, event.threadId, "running");
              return;
            }
            case "agent_message": {
              const at = yield* DateTime.now;
              const nativeItemId =
                event.itemId ?? `${providerTurn.id}:item:${turn.nextItemOrdinal}`;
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
                  ...(event.phase ? { phase: event.phase } : {}),
                  messageId,
                  text: event.text,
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
                  text: event.text,
                  attachments: [],
                  streaming: false,
                  createdBy: "agent",
                  creationSource: "provider",
                  createdAt: at,
                  updatedAt: at,
                },
              });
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

        const runTurn = Effect.gen(function* () {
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
                if (event.type === "turn.completed") sawTurnCompleted = true;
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
          } else if (exitCode !== 0 && !sawTurnCompleted) {
            const detail = stderrTail.trim();
            yield* finishTurn(turn, {
              status: "failed",
              message: detail
                ? `Codex cloud exited with code ${exitCode}: ${detail}`
                : `Codex cloud exited with code ${exitCode} before completing the turn.`,
            });
          } else {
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
        yield* runTurn.pipe(Effect.forkIn(scope));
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
          return yield* new ProviderAdapter.ProviderAdapterSteerRunUnsupportedError({
            driver: CODEX_CLOUD_DRIVER_KIND,
            providerThreadId: steerInput.providerThread.id,
          });
        }),
        interruptTurn: Effect.fn("CodexCloudAdapterV2.interruptTurn")(function* (interruptInput) {
          const turn = activeTurns.get(interruptInput.providerTurnId);
          if (turn === undefined) return;
          turn.interrupted = true;
          const child = turn.child;
          if (child !== null) {
            yield* child.kill().pipe(Effect.ignoreCause({ log: true }));
          }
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
              `Codex cloud thread ${snapshotInput.providerThread.id} cannot be read back; its history lives in T3 Code.`,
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
      } satisfies ProviderAdapter.ProviderAdapterV2SessionRuntime;
    }),
  });
});

export const makeCodexCloudAdapterV2Driver = {
  create: (input: ProviderAdapterDriverCreateInput<CodexSettings>) =>
    createCodexCloudAdapterV2(input).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapterDriverCreateError({
            driver: CODEX_CLOUD_DRIVER_KIND,
            instanceId: input.instanceId,
            detail: "Failed to create the Codex cloud orchestration adapter.",
            cause,
          }),
      ),
    ),
};
