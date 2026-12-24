import type { ProviderSessionId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2FileChangeDetail,
  OrchestrationV2ProviderTurn,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
  OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ProviderUserInputAnswers } from "@t3tools/contracts/providerPolicy";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

type ToolItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "command_execution" | "file_change" | "dynamic_tool" }
>;
type ToolItemBase =
  | "id"
  | "threadId"
  | "runId"
  | "nodeId"
  | "providerThreadId"
  | "providerTurnId"
  | "nativeItemRef"
  | "parentItemId"
  | "ordinal"
  | "status"
  | "startedAt"
  | "completedAt"
  | "updatedAt";
type ToolItemFields = ToolItem extends infer Item
  ? Item extends ToolItem
    ? Omit<Item, ToolItemBase>
    : never
  : never;

export interface CloudPushedFiles {
  readonly changes: ReadonlyArray<OrchestrationV2FileChangeDetail>;
  readonly diff: string;
}

/** Emits a cloud agent's tool calls and pushed files as the thread items a local agent has. */
export function makeCloudToolItemEmitter(input: {
  readonly driver: ProviderDriverKind;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly turnInput: ProviderAdapter.ProviderAdapterTurnInput;
  readonly providerTurn: OrchestrationV2ProviderTurn;
  readonly emit: (event: ProviderAdapter.ProviderAdapterEvent) => Effect.Effect<void>;
}) {
  const { driver, idAllocator, turnInput, providerTurn, emit } = input;
  const startedAtByItem = new Map<string, DateTime.Utc>();
  return Effect.fnUntraced(function* (item: {
    readonly nativeItemId: string;
    readonly ordinal: number;
    readonly done: boolean;
    readonly failed: boolean;
    readonly fields: ToolItemFields;
  }) {
    const now = yield* DateTime.now;
    const startedAt = startedAtByItem.get(item.nativeItemId) ?? now;
    startedAtByItem.set(item.nativeItemId, startedAt);
    const status = !item.done ? "running" : item.failed ? "failed" : "completed";
    const nativeItemRef = {
      driver,
      nativeId: item.nativeItemId,
      strength: "strong" as const,
    };
    const nodeId = idAllocator.derive.nodeFromProviderItem({
      driver,
      nativeItemId: item.nativeItemId,
    });
    yield* emit({
      type: "node.updated",
      driver,
      node: {
        id: nodeId,
        threadId: turnInput.threadId,
        runId: turnInput.runId,
        parentNodeId: turnInput.rootNodeId,
        rootNodeId: turnInput.rootNodeId,
        kind: "tool_call",
        status,
        countsForRun: false,
        providerThreadId: turnInput.providerThread.id,
        providerTurnId: providerTurn.id,
        nativeItemRef,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt,
        completedAt: item.done ? now : null,
      },
    });
    yield* emit({
      type: "turn_item.updated",
      driver,
      turnItem: {
        ...item.fields,
        id: idAllocator.derive.turnItemFromProviderItem({
          driver,
          nativeItemId: item.nativeItemId,
        }),
        threadId: turnInput.threadId,
        runId: turnInput.runId,
        nodeId,
        providerThreadId: turnInput.providerThread.id,
        providerTurnId: providerTurn.id,
        nativeItemRef,
        parentItemId: null,
        ordinal: item.ordinal,
        status,
        startedAt,
        completedAt: item.done ? now : null,
        updatedAt: now,
      },
    });
  });
}

/** How the user gives a vendor's cloud write access to a repository; Codex checks its own first. */
export const CLOUD_PUSH_ACCESS_FIX: Readonly<Record<string, string>> = {
  "claude-cloud":
    "install the Claude GitHub app on this repository (https://github.com/apps/claude/installations/select_target)",
  "antigravity-cloud":
    "connect GitHub in Antigravity: open the live terminal, run /plugin and sign in to GitHub",
};

/** Says why a cloud agent's finished work is not on the branch, and what the user can do about it. */
export const emitCloudPushBlocked = Effect.fn("emitCloudPushBlocked")(function* (input: {
  readonly driver: ProviderDriverKind;
  readonly vendor: string;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly turnInput: ProviderAdapter.ProviderAdapterTurnInput;
  readonly providerTurn: OrchestrationV2ProviderTurn;
  readonly emit: (event: ProviderAdapter.ProviderAdapterEvent) => Effect.Effect<void>;
  readonly ordinal: number;
}) {
  const { driver, idAllocator, turnInput, providerTurn } = input;
  const now = yield* DateTime.now;
  const nativeId = `${providerTurn.id}:push-blocked`;
  const message = `${input.vendor} could not push to GitHub, so its changes are only in its cloud session. To let it, ${CLOUD_PUSH_ACCESS_FIX[driver]}. Then ask it to push.`;
  yield* input.emit({
    type: "turn_item.updated",
    driver,
    turnItem: {
      id: idAllocator.derive.turnItemFromProviderItem({ driver, nativeItemId: nativeId }),
      threadId: turnInput.threadId,
      runId: turnInput.runId,
      nodeId: turnInput.rootNodeId,
      providerThreadId: turnInput.providerThread.id,
      providerTurnId: providerTurn.id,
      nativeItemRef: { driver, nativeId, strength: "strong" },
      parentItemId: null,
      ordinal: input.ordinal,
      type: "system_notice",
      level: "warning",
      status: "completed",
      title: message,
      message,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
    },
  });
});

/** Questions a session has asked in its thread and not had answered yet. */
export type PendingCloudQuestions = Map<
  RuntimeRequestId,
  Deferred.Deferred<ProviderUserInputAnswers>
>;

/** Asks something only the user can decide before a cloud session starts, in the thread itself. */
export const askCloudQuestion = Effect.fn("askCloudQuestion")(function* (input: {
  readonly driver: ProviderDriverKind;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly providerSessionId: ProviderSessionId;
  readonly turnInput: ProviderAdapter.ProviderAdapterTurnInput;
  readonly providerTurn: OrchestrationV2ProviderTurn;
  readonly emit: (event: ProviderAdapter.ProviderAdapterEvent) => Effect.Effect<void>;
  readonly pending: PendingCloudQuestions;
  readonly ordinal: number;
  readonly question: OrchestrationV2UserInputQuestion;
}) {
  const { driver, idAllocator, turnInput, providerTurn, emit, pending, question } = input;
  const nativeId = `${providerTurn.id}:question:${question.id}`;
  const nativeRef = { driver, nativeId, strength: "weak" as const };
  const requestId = yield* idAllocator.allocate.runtimeRequest({
    driver,
    providerTurnId: providerTurn.id,
    nativeRequestId: nativeId,
  });
  const nodeId = idAllocator.derive.approvalNode({ requestId });
  const createdAt = yield* DateTime.now;
  const publish = Effect.fnUntraced(function* (
    request: Pick<OrchestrationV2RuntimeRequest, "status" | "responseCapability" | "answers">,
    status: Extract<OrchestrationV2ExecutionNode["status"], "waiting" | "completed" | "cancelled">,
  ) {
    const now = yield* DateTime.now;
    const completedAt = status === "waiting" ? null : now;
    const { threadId, runId, rootNodeId } = turnInput;
    yield* emit({
      type: "runtime_request.updated",
      driver,
      threadId,
      runtimeRequest: {
        ...request,
        id: requestId,
        nodeId,
        providerTurnId: providerTurn.id,
        nativeRequestRef: nativeRef,
        kind: "user_input",
        createdAt,
        resolvedAt: completedAt,
      },
    });
    yield* emit({
      type: "node.updated",
      driver,
      node: {
        id: nodeId,
        threadId,
        runId,
        parentNodeId: rootNodeId,
        rootNodeId,
        kind: "user_input_request",
        status,
        countsForRun: false,
        providerThreadId: turnInput.providerThread.id,
        providerTurnId: providerTurn.id,
        nativeItemRef: nativeRef,
        runtimeRequestId: requestId,
        checkpointScopeId: null,
        startedAt: createdAt,
        completedAt,
      },
    });
    yield* emit({
      type: "turn_item.updated",
      driver,
      turnItem: {
        type: "user_input_request",
        id: idAllocator.derive.approvalTurnItem({ requestId }),
        threadId,
        runId,
        nodeId,
        providerThreadId: turnInput.providerThread.id,
        providerTurnId: providerTurn.id,
        nativeItemRef: nativeRef,
        parentItemId: null,
        ordinal: input.ordinal,
        status,
        title: null,
        requestId,
        questions: [question],
        startedAt: createdAt,
        completedAt,
        updatedAt: now,
      },
    });
  });

  const answered = yield* Deferred.make<ProviderUserInputAnswers>();
  let answers: ProviderUserInputAnswers | undefined;
  pending.set(requestId, answered);
  const ended = { type: "not_resumable" as const, reason: "This question has ended." };
  return yield* Effect.gen(function* () {
    yield* publish(
      {
        status: "pending",
        responseCapability: { type: "live", providerSessionId: input.providerSessionId },
      },
      "waiting",
    );
    answers = yield* Deferred.await(answered);
    return answers[question.id];
  }).pipe(
    Effect.onExit(() => {
      pending.delete(requestId);
      return answers === undefined
        ? publish({ status: "cancelled", responseCapability: ended }, "cancelled")
        : publish({ status: "resolved", responseCapability: ended, answers }, "completed");
    }),
  );
});

const TRUST_YES = "Yes, trust it";

/**
 * Trust lets a repository's files run code in every later session of that vendor's CLI on this
 * machine, so it is the user's to give, even though the cloud session never runs them here.
 */
export const askCloudTrustQuestion = (
  input: Omit<Parameters<typeof askCloudQuestion>[0], "question"> & {
    readonly vendor: string;
    readonly folder: string;
  },
) =>
  askCloudQuestion({
    ...input,
    question: {
      id: "trust",
      header: "Trust project",
      question: `${input.vendor} asks once per project before it starts a cloud session: do you trust the files in ${input.folder}?`,
      options: [
        {
          label: TRUST_YES,
          description: `Its files can run code when ${input.vendor} opens it on this machine.`,
        },
        { label: "No", description: "Do not start the cloud session." },
      ],
      allowCustomAnswer: false,
      required: true,
    },
  }).pipe(Effect.map((answer) => answer === TRUST_YES));

/** The files a cloud turn pushed, read from Git rather than from what the agent said it did. */
export function cloudPushedFilesFields(files: CloudPushedFiles): ToolItemFields | null {
  const [first] = files.changes;
  if (first === undefined) return null;
  return {
    type: "file_change",
    title: null,
    fileName: first.path,
    changes: files.changes,
    ...(files.diff.length === 0 ? {} : { diffStr: files.diff }),
  };
}

const NAME_STATUS_OPERATIONS: Readonly<Record<string, string>> = {
  A: "add",
  D: "delete",
  M: "update",
  T: "update",
  R: "update",
  C: "add",
};

/** `git diff --name-status -z` as file changes. */
export function parseNameStatus(stdout: string): ReadonlyArray<OrchestrationV2FileChangeDetail> {
  const fields = stdout.split("\0");
  const changes: Array<OrchestrationV2FileChangeDetail> = [];
  for (let index = 0; index + 1 < fields.length;) {
    const status = fields[index++] ?? "";
    const operation = NAME_STATUS_OPERATIONS[status.charAt(0)];
    const path = fields[index++] ?? "";
    const renamed = status.startsWith("R") || status.startsWith("C") ? fields[index++] : undefined;
    if (operation === undefined || path.length === 0) continue;
    changes.push(
      renamed === undefined
        ? { operation, path }
        : status.startsWith("R")
          ? { operation, path: renamed, oldPath: path }
          : { operation, path: renamed },
    );
  }
  return changes;
}
