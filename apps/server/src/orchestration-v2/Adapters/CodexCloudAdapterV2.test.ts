import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CodexSettings,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  buildCodexCloudExecArgs,
  CODEX_CLOUD_DRIVER_KIND,
  codexCloudOpeningPreamble,
  createCodexCloudAdapterV2,
  parseCodexCloudExecLine,
} from "./CodexCloudAdapterV2.ts";

const decodeCodexSettings = Schema.decodeSync(CodexSettings);

describe("CodexCloudAdapterV2.parseCodexCloudExecLine", () => {
  it("parses thread, commentary, final, completion and error lines", () => {
    expect(parseCodexCloudExecLine('{"type":"thread.started","thread_id":"task-123"}')).toEqual({
      type: "thread.started",
      threadId: "task-123",
    });
    expect(
      parseCodexCloudExecLine(
        '{"type":"item.completed","item":{"id":"msg-1","type":"agent_message","text":"Working on it","phase":"commentary"}}',
      ),
    ).toEqual({
      type: "agent_message",
      itemId: "msg-1",
      text: "Working on it",
      phase: "commentary",
    });
    expect(
      parseCodexCloudExecLine(
        '{"type":"item.completed","item":{"id":"msg-2","type":"agent_message","text":"Done","phase":"final_answer"}}',
      ),
    ).toEqual({ type: "agent_message", itemId: "msg-2", text: "Done", phase: "final_answer" });
    expect(parseCodexCloudExecLine('{"type":"turn.completed","usage":{}}')).toEqual({
      type: "turn.completed",
    });
    expect(parseCodexCloudExecLine('{"type":"error","message":"boom"}')).toEqual({
      type: "error",
      message: "boom",
    });
    expect(parseCodexCloudExecLine("not json")).toEqual({ type: "unknown" });
    expect(
      parseCodexCloudExecLine('{"type":"item.completed","item":{"type":"command_execution"}}'),
    ).toEqual({
      type: "unknown",
    });
  });

  it("builds first-turn and resume exec args", () => {
    expect(buildCodexCloudExecArgs({})).toEqual(["exec", "--cloud", "--json", "-"]);
    expect(buildCodexCloudExecArgs({ model: "gpt-test" })).toEqual([
      "exec",
      "--cloud",
      "--json",
      "--model",
      "gpt-test",
      "-",
    ]);
    expect(buildCodexCloudExecArgs({ taskId: "task-123", model: "gpt-test" })).toEqual([
      "exec",
      "resume",
      "task-123",
      "--cloud",
      "--json",
      "--model",
      "gpt-test",
      "-",
    ]);
  });
});

interface FakeSpawn {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  stdinText: string;
  stdinClosed: boolean;
}

const CANNED_LINES = [
  '{"type":"thread.started","thread_id":"task-123"}',
  '{"type":"turn.started"}',
  '{"type":"item.completed","item":{"id":"msg-1","type":"agent_message","text":"On it","phase":"commentary"}}',
  '{"type":"item.completed","item":{"id":"msg-2","type":"agent_message","text":"All done","phase":"final_answer"}}',
  '{"type":"turn.completed"}',
];

function makeFakeSpawner(spawns: Array<FakeSpawn>) {
  return ChildProcessSpawner.make((command) => {
    const args = ChildProcess.isStandardCommand(command)
      ? command.args.map((word) => String(word))
      : [];
    const record: FakeSpawn = {
      command: ChildProcess.isStandardCommand(command) ? command.command : "",
      args,
      stdinText: "",
      stdinClosed: false,
    };
    spawns.push(record);
    const stdin = Sink.forEach((chunk: Uint8Array) =>
      Effect.sync(() => {
        record.stdinText += new TextDecoder().decode(chunk);
      }),
    ).pipe(
      Sink.ensuring(
        Effect.sync(() => {
          record.stdinClosed = true;
        }),
      ),
    );
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(424242),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.never,
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin,
        stdout: Stream.fromIterable(
          CANNED_LINES.map((line) => new TextEncoder().encode(`${line}\n`)),
        ),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
}

const threadId = ThreadId.make("thread:cloud-test");
const providerSessionId = ProviderSessionId.make("provider-session:cloud-test");
const instanceId = ProviderInstanceId.make("codex-cloud");
const modelSelection = { instanceId, model: "gpt-test" } as const;

const makeAppThread = (now: DateTime.Utc): OrchestrationV2AppThread => ({
  createdBy: "user",
  creationSource: "web",
  id: threadId,
  projectId: ProjectId.make("project:cloud-test"),
  title: "Cloud test",
  providerInstanceId: instanceId,
  modelSelection,
  runtimeMode: "auto",
  interactionMode: "default",
  branch: "t3code/cloud/abcd1234",
  worktreePath: null,
  activeProviderThreadId: null,
  pullRequests: [],
  lineage: {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: threadId,
  },
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  lastVisitedAt: null,
  deletedAt: null,
  providerCloud: {
    providerDriver: CODEX_CLOUD_DRIVER_KIND,
    branch: "t3code/cloud/abcd1234",
    remoteUrl: null,
    taskId: null,
    status: "starting",
  },
});

it.effect("spawns codex exec with stdin closed, records the task, and resumes by task id", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawns: Array<FakeSpawn> = [];
      const spawnerLayer = Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        makeFakeSpawner(spawns),
      );
      const adapter = yield* createCodexCloudAdapterV2({
        instanceId,
        displayName: undefined,
        accentColor: undefined,
        environment: [],
        enabled: true,
        config: decodeCodexSettings({}),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(spawnerLayer, IdAllocator.layer).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      );

      const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
        runtimeMode: "auto",
        interactionMode: "default",
        cwd: null,
      });
      const session = yield* adapter.openSession({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });

      const firstTerminal = yield* Deferred.make<void>();
      const secondTerminal = yield* Deferred.make<void>();
      const events: Array<ProviderAdapter.ProviderAdapterEvent> = [];
      yield* session.events.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            events.push(event);
            if (event.type === "turn.terminal") {
              const count = events.filter((candidate) => candidate.type === "turn.terminal").length;
              if (count >= 1) Deferred.doneUnsafe(firstTerminal, Exit.void);
              if (count >= 2) Deferred.doneUnsafe(secondTerminal, Exit.void);
            }
          }),
        ),
        Effect.forkScoped,
      );

      const providerThread = yield* session.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      const appThread = makeAppThread(now);

      const firstTurn = (
        text: string,
        ordinal: number,
        thread: OrchestrationV2ProviderThread,
        app: OrchestrationV2AppThread,
      ) => ({
        appThread: app,
        threadId,
        runId: RunId.make(`run:cloud-test:${ordinal}`),
        runOrdinal: ordinal,
        providerTurnOrdinal: ordinal,
        attemptId: RunAttemptId.make(`attempt:cloud-test:${ordinal}`),
        rootNodeId: NodeId.make(`node:cloud-test:${ordinal}`),
        providerThread: thread,
        message: {
          messageId: MessageId.make(`message:cloud-test:${ordinal}`),
          text,
          attachments: [],
          createdBy: "user" as const,
          creationSource: "web" as const,
        },
        modelSelection,
        runtimePolicy,
      });

      yield* session.startTurn(firstTurn("Fix the bug", 1, providerThread, appThread));
      yield* Deferred.await(firstTerminal).pipe(Effect.timeoutOption("10 seconds"), Effect.asVoid);
      expect(spawns).toHaveLength(1);
      expect(spawns[0]?.args).toEqual(["exec", "--cloud", "--json", "--model", "gpt-test", "-"]);
      expect(spawns[0]?.stdinText).toBe(
        codexCloudOpeningPreamble("t3code/cloud/abcd1234") + "Fix the bug",
      );
      expect(spawns[0]?.stdinClosed).toBe(true);

      const messages = events.flatMap((event) =>
        event.type === "message.updated" ? [event.message] : [],
      );
      expect(messages.map((message) => message.text)).toEqual(["On it", "All done"]);
      const updatedThreads = events.flatMap((event) =>
        event.type === "provider_thread.updated" ? [event.providerThread] : [],
      );
      expect(updatedThreads.some((thread) => thread.nativeThreadRef?.nativeId === "task-123")).toBe(
        true,
      );
      const created = events.flatMap((event) =>
        event.type === "app_thread.created" ? [event.appThread] : [],
      );
      expect(
        created.some(
          (thread) =>
            thread.providerCloud?.taskId === "task-123" &&
            thread.providerCloud?.status === "running",
        ),
      ).toBe(true);

      const resumedThread =
        updatedThreads.find((thread) => thread.nativeThreadRef?.nativeId === "task-123") ??
        providerThread;
      const resumedAppThread: OrchestrationV2AppThread = {
        ...appThread,
        providerCloud: {
          providerDriver: CODEX_CLOUD_DRIVER_KIND,
          branch: "t3code/cloud/abcd1234",
          remoteUrl: null,
          taskId: "task-123",
          status: "completed",
        },
      };
      yield* session.startTurn(firstTurn("Follow up please", 2, resumedThread, resumedAppThread));
      yield* Deferred.await(secondTerminal).pipe(Effect.timeoutOption("10 seconds"), Effect.asVoid);

      expect(spawns).toHaveLength(2);
      expect(spawns[1]?.args).toEqual([
        "exec",
        "resume",
        "task-123",
        "--cloud",
        "--json",
        "--model",
        "gpt-test",
        "-",
      ]);
      expect(spawns[1]?.stdinText).toBe("Follow up please");
      expect(spawns[1]?.stdinClosed).toBe(true);
    }),
  ),
);
