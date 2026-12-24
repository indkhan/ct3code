import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  type ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CodexSettings } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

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
    expect(
      parseCodexCloudExecLine('{"type":"turn.failed","error":{"message":"active turn"}}'),
    ).toEqual({
      type: "error",
      message: "active turn",
    });
    expect(parseCodexCloudExecLine("not json")).toEqual({ type: "unknown" });
    expect(
      parseCodexCloudExecLine('{"type":"item.completed","item":{"type":"command_execution"}}'),
    ).toEqual({
      type: "unknown",
    });
  });

  it("builds first-turn and resume exec args", () => {
    expect(buildCodexCloudExecArgs({ environmentId: "env1" })).toEqual([
      "exec",
      "--cloud",
      "--json",
      "--env",
      "env1",
      "-",
    ]);
    expect(buildCodexCloudExecArgs({ taskId: "a", environmentId: "env1" })).not.toContain("--env");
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
      // Terminal delivery can immediately start the queued turn. Its cloud state must be settled first.
      const settled = events.findIndex(
        (event) =>
          event.type === "app_thread.created" &&
          event.appThread.providerCloud?.status === "completed",
      );
      expect(settled).toBeGreaterThanOrEqual(0);
      expect(settled).toBeLessThan(events.findIndex((event) => event.type === "turn.terminal"));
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
      expect(spawns[1]?.args).toEqual(["exec", "resume", "task-123", "--cloud", "--json", "-"]);
      expect(spawns[1]?.stdinText).toBe("Follow up please");
      expect(spawns[1]?.stdinClosed).toBe(true);
    }),
  ),
);

it.live("re-attaches after a restart by watching the branch instead of resuming the task", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const branch = "t3code/cloud/abcd1234";
      const spawns: Array<FakeSpawn> = [];
      const gitOutputs: Record<string, string> = {
        // This machine last saw aaa111; origin has moved on while the server was down.
        "rev-parse": "aaa111\n",
        "ls-remote": `bbb222\trefs/heads/${branch}\n`,
        log: "abc1234\tFix the bug\n",
      };
      const spawner = ChildProcessSpawner.make((command) => {
        const args = ChildProcess.isStandardCommand(command)
          ? command.args.map((word) => String(word))
          : [];
        spawns.push({
          command: ChildProcess.isStandardCommand(command) ? command.command : "",
          args,
          stdinText: "",
          stdinClosed: false,
        });
        const text = gitOutputs[args[0] ?? ""] ?? "";
        return Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(424242),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
            exitStatus: Effect.never,
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: text.length === 0 ? Stream.empty : Stream.make(new TextEncoder().encode(text)),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        );
      });
      const adapter = yield* createCodexCloudAdapterV2(
        {
          instanceId,
          displayName: undefined,
          accentColor: undefined,
          environment: [],
          enabled: true,
          config: decodeCodexSettings({}),
        },
        { pollIntervalMs: 10 },
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
            IdAllocator.layer,
          ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
        ),
      );
      const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
        runtimeMode: "auto",
        interactionMode: "default",
        cwd: "/repo",
      });
      const session = yield* adapter.openSession({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const events: Array<ProviderAdapter.ProviderAdapterEvent> = [];
      const terminal = yield* Deferred.make<void>();
      yield* session.events.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            events.push(event);
            if (event.type === "turn.terminal") Deferred.doneUnsafe(terminal, Exit.void);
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
      const appThread: OrchestrationV2AppThread = {
        ...makeAppThread(now),
        providerCloud: {
          providerDriver: CODEX_CLOUD_DRIVER_KIND,
          branch,
          remoteUrl: null,
          taskId: "task-123",
          status: "running",
        },
      };
      yield* session.startTurn({
        appThread,
        threadId,
        runId: RunId.make("run:cloud-test:1"),
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: RunAttemptId.make("attempt:cloud-test:1"),
        rootNodeId: NodeId.make("node:cloud-test:1"),
        providerThread: {
          ...providerThread,
          nativeThreadRef: {
            driver: CODEX_CLOUD_DRIVER_KIND,
            nativeId: "task-123",
            strength: "strong",
          },
        },
        message: {
          messageId: MessageId.make("message:cloud-test:1"),
          text: "Fix the bug",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
        modelSelection,
        runtimePolicy,
      });
      yield* Deferred.await(terminal).pipe(Effect.timeout("10 seconds"));

      expect(spawns.some((spawn) => spawn.command === "codex" || spawn.args[0] === "exec")).toBe(
        false,
      );
      const texts = events.flatMap((event) =>
        event.type === "message.updated" ? [event.message.text] : [],
      );
      expect(texts.some((text) => text.includes("CT3 Code restarted"))).toBe(true);
      expect(texts.at(-1)).toContain('Pushed "Fix the bug" (`abc1234`)');
      expect(
        events.some((event) => event.type === "turn.terminal" && event.status === "completed"),
      ).toBe(true);
    }),
  ),
);

it.live("steers and stops a running turn through the attached cloud terminal", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const finish = yield* Deferred.make<void>();
      const resent = yield* Deferred.make<void>();
      const encode = (line: string) => new TextEncoder().encode(`${line}\n`);
      const written: Array<string> = [];
      const spawner = ChildProcessSpawner.make(() =>
        Effect.gen(function* () {
          written.push("exec");
          if (written[0] === "\u001b") yield* Deferred.succeed(resent, undefined);
          const killed = yield* Deferred.make<void>();
          return ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(424242),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
            exitStatus: Effect.never,
            isRunning: Effect.succeed(false),
            kill: () => Deferred.succeed(killed, undefined).pipe(Effect.asVoid),
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.make(encode(CANNED_LINES[0]!)).pipe(
              Stream.concat(
                Stream.fromEffect(
                  Effect.raceFirst(
                    Deferred.await(finish).pipe(Effect.as([encode(CANNED_LINES[4]!)])),
                    Deferred.await(killed).pipe(Effect.as([])),
                  ),
                ).pipe(Stream.flatMap((lines) => Stream.fromIterable(lines))),
              ),
            ),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          });
        }),
      );
      const ptyArgs: Array<ReadonlyArray<string>> = [];
      const pty = PtyAdapter.PtyAdapter.of({
        spawn: (input) =>
          Effect.sync(() => {
            ptyArgs.push(input.args ?? []);
            let draw = (_data: string): void => undefined;
            const rule = "\u2500".repeat(30);
            const show = (sent: string, typed: string, working = true) =>
              draw(
                [
                  "\u001b[2J\u001b[H\u203a Fix the bug",
                  sent,
                  working ? "\u2022 Working (2s \u2022 esc to interrupt)" : "",
                  rule,
                  `\u203a ${typed}`,
                  rule,
                ].join("\r\n"),
              );
            return {
              pid: 424243,
              write: (data) => {
                written.push(String(data));
                if (data === "\r") show("\u203a Use tabs", "Ask Codex");
                else if (data === "\u001b") show("\u203a Use tabs", "Ask Codex", false);
                else show("", "Use tabs");
              },
              resize: () => undefined,
              kill: () => undefined,
              onData: (callback) => {
                draw = callback;
                show("", "Ask Codex");
                return () => undefined;
              },
              onExit: () => () => undefined,
            } satisfies PtyAdapter.PtyProcess;
          }),
      });
      const adapter = yield* createCodexCloudAdapterV2({
        instanceId,
        displayName: undefined,
        accentColor: undefined,
        environment: [],
        enabled: true,
        config: decodeCodexSettings({}),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Layer.succeed(PtyAdapter.PtyAdapter, pty),
            IdAllocator.layer,
          ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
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
      const started = yield* Deferred.make<ProviderTurnId>();
      const terminal = yield* Deferred.make<void>();
      yield* session.events.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            if (
              event.type === "provider_thread.updated" &&
              event.providerThread.nativeThreadRef?.nativeId === "task-123" &&
              turnId !== undefined
            )
              Deferred.doneUnsafe(started, Exit.succeed(turnId));
            if (event.type === "provider_turn.updated") turnId = event.providerTurn.id;
            if (event.type === "turn.terminal") Deferred.doneUnsafe(terminal, Exit.void);
          }),
        ),
        Effect.forkScoped,
      );
      let turnId: ProviderTurnId | undefined;
      const turnInput = {
        appThread: makeAppThread(yield* DateTime.now),
        threadId,
        runId: RunId.make("run:cloud-steer"),
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: RunAttemptId.make("attempt:cloud-steer"),
        rootNodeId: NodeId.make("node:cloud-steer"),
        providerThread: yield* session.ensureThread({ threadId, modelSelection, runtimePolicy }),
        message: {
          messageId: MessageId.make("message:cloud-steer"),
          text: "Fix the bug",
          attachments: [],
          createdBy: "user" as const,
          creationSource: "web" as const,
        },
        modelSelection,
        runtimePolicy,
      };
      yield* session.startTurn(turnInput);
      const providerTurnId = yield* Deferred.await(started).pipe(Effect.timeout("10 seconds"));
      yield* session.steerTurn({
        ...turnInput,
        message: { ...turnInput.message, text: "Use tabs" },
        providerTurnId,
      });
      expect(ptyArgs).toEqual([["resume", "--cloud", "task-123"]]);
      expect(written).toEqual(["exec", "\u001b[200~Use tabs\u001b[201~", "\r"]);

      // Codex refuses a message while the stopped turn still runs in its cloud.
      written.length = 0;
      yield* session.interruptTurn({
        providerThread: turnInput.providerThread,
        providerTurnId,
      });
      yield* Deferred.await(terminal).pipe(Effect.timeout("10 seconds"));
      yield* session.startTurn({
        ...turnInput,
        runId: RunId.make("run:cloud-after-stop"),
        providerThread: {
          ...turnInput.providerThread,
          nativeThreadRef: {
            driver: turnInput.providerThread.driver,
            nativeId: "task-123",
            strength: "strong",
          },
        },
        attemptId: RunAttemptId.make("attempt:cloud-after-stop"),
        rootNodeId: NodeId.make("node:cloud-after-stop"),
        runOrdinal: 2,
        providerTurnOrdinal: 2,
      });
      yield* Deferred.await(resent).pipe(Effect.timeout("10 seconds"));
      expect(written).toEqual(["\u001b", "exec"]);
    }),
  ),
);
