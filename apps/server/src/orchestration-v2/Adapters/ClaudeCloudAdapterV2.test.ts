import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ClaudeSettings,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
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
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  buildClaudeCloudFollowUpArgs,
  CLAUDE_CLOUD_DRIVER_KIND,
  claudeCloudOpeningPreamble,
  cloudBranchAdvanced,
  createClaudeCloudAdapterV2,
  parseClaudeCloudJsonResult,
  parseClaudeCloudPtyOutput,
  parseLsRemoteRefs,
  signalClaudeCloudTurnComplete,
  stripAnsiCodes,
} from "./ClaudeCloudAdapterV2.ts";

const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);

describe("ClaudeCloudAdapterV2 parsing", () => {
  it("strips ANSI escapes from PTY output", () => {
    expect(stripAnsiCodes("\u001b[36mCreated\u001b[0m cloud session\r\n")).toBe(
      "Created cloud session\n",
    );
  });

  it("reads the session id and URL from PTY output", () => {
    const output =
      "\u001b[32mCreated cloud session\u001b[0m\r\n" +
      "View: https://claude.ai/code/session_abc123\r\n" +
      "Resume with: claude --teleport session_abc123\r\n";
    expect(parseClaudeCloudPtyOutput(output)).toEqual({
      sessionId: "session_abc123",
      remoteUrl: "https://claude.ai/code/session_abc123",
    });
    expect(parseClaudeCloudPtyOutput("nothing here")).toEqual({});
  });

  it("parses the follow-up JSON reply", () => {
    expect(
      parseClaudeCloudJsonResult(
        '{"ok":true,"session_id":"session_xyz","url":"https://claude.ai/code/session_xyz"}',
      ),
    ).toEqual({
      type: "result",
      ok: true,
      sessionId: "session_xyz",
      remoteUrl: "https://claude.ai/code/session_xyz",
    });
    expect(parseClaudeCloudJsonResult("noise\n")).toEqual({ type: "unknown" });
    expect(buildClaudeCloudFollowUpArgs({ prompt: "hi", taskId: "session_xyz" })).toEqual([
      "-p",
      "hi",
      "--cloud",
      "session_xyz",
      "--output-format",
      "json",
    ]);
  });

  it("detects branch pushes and new claude branches", () => {
    const branch = "t3code/cloud/abcd1234";
    const baseline = parseLsRemoteRefs(`aaa111\trefs/heads/${branch}\n`);
    expect(
      cloudBranchAdvanced({
        baseline,
        next: parseLsRemoteRefs(`aaa111\trefs/heads/${branch}\n`),
        branch,
      }),
    ).toBe(false);
    expect(
      cloudBranchAdvanced({
        baseline,
        next: parseLsRemoteRefs(`bbb222\trefs/heads/${branch}\n`),
        branch,
      }),
    ).toBe(true);
    expect(
      cloudBranchAdvanced({
        baseline,
        next: parseLsRemoteRefs(
          `aaa111\trefs/heads/${branch}\nccc333\trefs/heads/claude/fix-bug-x1\n`,
        ),
        branch,
      }),
    ).toBe(true);
  });

  it("opens on the pushed branch without a checkout step", () => {
    const preamble = claudeCloudOpeningPreamble("t3code/cloud/abcd1234");
    expect(preamble).toContain("already on t3code/cloud/abcd1234");
    expect(preamble).toContain("push them to t3code/cloud/abcd1234 on origin");
    expect(preamble).not.toContain("checkout -b");
  });
});

interface FakeSpawn {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  stdinClosed: boolean;
}

const ANSI_PTY_OUTPUT =
  "\u001b[36mCreated cloud session\u001b[0m\r\n" +
  "View: https://claude.ai/code/session_abc123\r\n" +
  "Resume with: claude --teleport session_abc123\r\n";

function makeFakePtyAdapter(spawns: Array<PtyAdapter.PtySpawnInput>) {
  return PtyAdapter.PtyAdapter.of({
    spawn: (input) =>
      Effect.sync(() => {
        spawns.push(input);
        const dataListeners = new Set<(data: string) => void>();
        const exitListeners = new Set<(event: PtyAdapter.PtyExitEvent) => void>();
        const process: PtyAdapter.PtyProcess = {
          pid: 424242,
          write: () => undefined,
          resize: () => undefined,
          kill: () => {
            for (const listener of exitListeners) listener({ exitCode: 0, signal: null });
          },
          onData: (callback) => {
            dataListeners.add(callback);
            callback(ANSI_PTY_OUTPUT);
            return () => dataListeners.delete(callback);
          },
          onExit: (callback) => {
            exitListeners.add(callback);
            callback({ exitCode: 0, signal: null });
            return () => exitListeners.delete(callback);
          },
        };
        return process;
      }),
  });
}

function makeFakeSpawner(spawns: Array<FakeSpawn>, lsRemoteOutputs: ReadonlyArray<string>) {
  let lsRemoteCall = 0;
  return ChildProcessSpawner.make((command) => {
    const args = ChildProcess.isStandardCommand(command)
      ? command.args.map((word) => String(word))
      : [];
    const record: FakeSpawn = {
      command: ChildProcess.isStandardCommand(command) ? command.command : "",
      args,
      stdinClosed: false,
    };
    spawns.push(record);
    const stdin = Sink.drain.pipe(
      Sink.ensuring(
        Effect.sync(() => {
          record.stdinClosed = true;
        }),
      ),
    );
    const stdoutFor = (text: string) =>
      text.length === 0 ? Stream.empty : Stream.make(new TextEncoder().encode(text));
    let stdout: Stream.Stream<Uint8Array> = Stream.empty;
    if (args[0] === "rev-parse") {
      stdout = stdoutFor("/repo\n");
    } else if (args[0] === "ls-remote") {
      const output = lsRemoteOutputs[Math.min(lsRemoteCall, lsRemoteOutputs.length - 1)] ?? "";
      lsRemoteCall += 1;
      stdout = stdoutFor(output);
    } else if (args[0] === "-p") {
      stdout = stdoutFor(
        '{"ok":true,"session_id":"session_abc123","url":"https://claude.ai/code/session_abc123"}\n',
      );
    }
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(424243),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.never,
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin,
        stdout,
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
}

const threadId = ThreadId.make("thread:claude-cloud-test");
const providerSessionId = ProviderSessionId.make("provider-session:claude-cloud-test");
const instanceId = ProviderInstanceId.make("claude-cloud");
const modelSelection = { instanceId, model: "claude-test" } as const;
const BRANCH = "t3code/cloud/abcd1234";

const makeAppThread = (
  now: DateTime.Utc,
  overrides?: Partial<OrchestrationV2AppThread>,
): OrchestrationV2AppThread => ({
  createdBy: "user",
  creationSource: "web",
  id: threadId,
  projectId: ProjectId.make("project:claude-cloud-test"),
  title: "Claude cloud test",
  providerInstanceId: instanceId,
  modelSelection,
  runtimeMode: "auto",
  interactionMode: "default",
  branch: BRANCH,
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
    providerDriver: ProviderDriverKind.make("claude-cloud"),
    branch: BRANCH,
    remoteUrl: null,
    taskId: null,
    status: "starting",
  },
  ...overrides,
});

const lsRemote = (sha: string) => `${sha}\trefs/heads/${BRANCH}\n`;

function openAdapter(
  spawns: Array<FakeSpawn>,
  ptySpawns: Array<PtyAdapter.PtySpawnInput>,
  lsRemoteOutputs: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const adapter = yield* createClaudeCloudAdapterV2(
      {
        instanceId,
        displayName: undefined,
        accentColor: undefined,
        environment: [],
        enabled: true,
        config: decodeClaudeSettings({}),
      },
      { pollIntervalMs: 10, firstTurnTimeoutMs: 5_000 },
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(
            ChildProcessSpawner.ChildProcessSpawner,
            makeFakeSpawner(spawns, lsRemoteOutputs),
          ),
          Layer.succeed(PtyAdapter.PtyAdapter, makeFakePtyAdapter(ptySpawns)),
          IdAllocator.layer,
        ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
      ),
    );
    const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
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
    const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
    const terminal = yield* Deferred.make<void>();
    const cloudCompleted = yield* Deferred.make<void>();
    const sent = yield* Deferred.make<void>();
    yield* session.events.pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          events.push(event);
          if (event.type === "message.updated") Deferred.doneUnsafe(sent, Exit.void);
          if (event.type === "turn.terminal") {
            Deferred.doneUnsafe(terminal, Exit.void);
          }
          if (
            event.type === "app_thread.created" &&
            event.appThread.providerCloud?.status === "completed"
          ) {
            Deferred.doneUnsafe(cloudCompleted, Exit.void);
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
    return { session, events, terminal, cloudCompleted, sent, providerThread, runtimePolicy };
  });
}

const turnInputFor = (
  text: string,
  ordinal: number,
  thread: OrchestrationV2ProviderThread,
  app: OrchestrationV2AppThread,
) => ({
  appThread: app,
  threadId,
  runId: RunId.make(`run:claude-cloud-test:${ordinal}`),
  runOrdinal: ordinal,
  providerTurnOrdinal: ordinal,
  attemptId: RunAttemptId.make(`attempt:claude-cloud-test:${ordinal}`),
  rootNodeId: NodeId.make(`node:claude-cloud-test:${ordinal}`),
  providerThread: thread,
  message: {
    messageId: MessageId.make(`message:claude-cloud-test:${ordinal}`),
    text,
    attachments: [],
    createdBy: "user" as const,
    creationSource: "web" as const,
  },
  modelSelection,
  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
    runtimeMode: "auto",
    interactionMode: "default",
    cwd: "/repo",
  }),
});

it.live("launches the first turn in a PTY worktree and completes on the branch push", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawns: Array<FakeSpawn> = [];
      const ptySpawns: Array<PtyAdapter.PtySpawnInput> = [];
      const { session, events, terminal, cloudCompleted, providerThread } = yield* openAdapter(
        spawns,
        ptySpawns,
        [lsRemote("aaa111"), lsRemote("aaa111"), lsRemote("bbb222")],
      );
      const now = yield* DateTime.now;
      yield* session.startTurn(turnInputFor("Fix the bug", 1, providerThread, makeAppThread(now)));
      yield* Deferred.await(terminal).pipe(Effect.timeout("10 seconds"));
      yield* Deferred.await(cloudCompleted).pipe(Effect.timeout("10 seconds"));

      expect(ptySpawns).toHaveLength(1);
      expect(ptySpawns[0]?.args).toEqual(["--cloud", "Fix the bug"]);
      expect(ptySpawns[0]?.cwd).toContain(".t3-cloud-worktrees");
      expect(spawns.some((spawn) => spawn.args[0] === "worktree" && spawn.args[1] === "add")).toBe(
        true,
      );
      expect(
        spawns.some((spawn) => spawn.args[0] === "worktree" && spawn.args[1] === "remove"),
      ).toBe(true);

      const messages = events.flatMap((event) =>
        event.type === "message.updated" ? [event.message] : [],
      );
      expect(
        messages.some((message) => message.text.includes("https://claude.ai/code/session_abc123")),
      ).toBe(true);
      const created = events.flatMap((event) =>
        event.type === "app_thread.created" ? [event.appThread] : [],
      );
      expect(
        created.some(
          (thread) =>
            thread.providerCloud?.taskId === "session_abc123" &&
            thread.providerCloud?.remoteUrl === "https://claude.ai/code/session_abc123" &&
            thread.providerCloud?.status === "running",
        ),
      ).toBe(true);
      expect(created.some((thread) => thread.providerCloud?.status === "completed")).toBe(true);
      expect(
        events.some((event) => event.type === "turn.terminal" && event.status === "completed"),
      ).toBe(true);
      expect(CLAUDE_CLOUD_DRIVER_KIND).toBe("claude-cloud");
    }),
  ),
);

it.live("sends follow-ups as JSON and completes on manual mark-done", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawns: Array<FakeSpawn> = [];
      const ptySpawns: Array<PtyAdapter.PtySpawnInput> = [];
      const { session, events, terminal, sent, providerThread } = yield* openAdapter(
        spawns,
        ptySpawns,
        [lsRemote("aaa111")],
      );
      const now = yield* DateTime.now;
      const resumedThread: OrchestrationV2ProviderThread = {
        ...providerThread,
        nativeThreadRef: {
          driver: CLAUDE_CLOUD_DRIVER_KIND,
          nativeId: "session_abc123",
          strength: "strong",
        },
        status: "idle",
      };
      const appThread = makeAppThread(now, {
        providerCloud: {
          providerDriver: CLAUDE_CLOUD_DRIVER_KIND,
          branch: BRANCH,
          remoteUrl: "https://claude.ai/code/session_abc123",
          taskId: "session_abc123",
          status: "completed",
        },
      });
      yield* session.startTurn(turnInputFor("Follow up please", 2, resumedThread, appThread));
      yield* Deferred.await(sent).pipe(Effect.timeout("10 seconds"));
      const runningTurn = events.findLast((event) => event.type === "provider_turn.updated");
      if (runningTurn?.type !== "provider_turn.updated") {
        return yield* Effect.die(new Error("expected a running provider turn"));
      }
      yield* session.steerTurn({
        ...turnInputFor("Change direction", 2, resumedThread, appThread),
        providerTurnId: runningTurn.providerTurn.id,
      });
      expect(signalClaudeCloudTurnComplete(threadId)).toBe(true);
      yield* Deferred.await(terminal).pipe(Effect.timeout("10 seconds"));

      expect(ptySpawns).toHaveLength(0);
      const claudeSpawns = spawns.filter((spawn) => spawn.args[0] === "-p");
      expect(claudeSpawns).toHaveLength(2);
      expect(claudeSpawns[1]?.args.slice(0, 4)).toEqual([
        "-p",
        "Change direction",
        "--cloud",
        "session_abc123",
      ]);
      expect(claudeSpawns[0]?.args).toEqual([
        "-p",
        "Follow up please",
        "--cloud",
        "session_abc123",
        "--output-format",
        "json",
      ]);
      expect(claudeSpawns[0]?.stdinClosed).toBe(true);
      expect(
        events.some((event) => event.type === "turn.terminal" && event.status === "completed"),
      ).toBe(true);
    }),
  ),
);
