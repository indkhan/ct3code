import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AntigravitySettings,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  TERMINAL_BRACKETED_PASTE_START,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  type TerminalEvent,
  type TerminalSessionSnapshot,
  type TerminalSummary,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as terminals from "../../terminal/Manager.ts";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  ANTIGRAVITY_CLOUD_DRIVER_KIND,
  ANTIGRAVITY_CLOUD_TERMINAL_ID,
  AntigravityCloudProviderCapabilitiesV2,
  antigravityCloudOpeningPreamble,
  antigravityCloudOutputReady,
  buildAntigravityCloudLaunchArgs,
  buildAntigravityCloudLaunchCommand,
  createAntigravityCloudAdapterV2,
  parseAntigravityConversationId,
  remoteRepoNameFromUrl,
  signalAntigravityCloudTurnComplete,
  shellQuoteArg,
} from "./AntigravityCloudAdapterV2.ts";

const decodeAntigravitySettings = Schema.decodeSync(AntigravitySettings);

describe("AntigravityCloudAdapterV2 helpers", () => {
  it("builds fresh and resume launch args", () => {
    expect(buildAntigravityCloudLaunchArgs({})).toEqual(["--remote-agent"]);
    expect(buildAntigravityCloudLaunchArgs({ taskId: null })).toEqual(["--remote-agent"]);
    expect(buildAntigravityCloudLaunchArgs({ taskId: "conv-abc123" })).toEqual([
      "--remote-agent",
      "--conversation=conv-abc123",
    ]);
  });

  it("quotes launch commands per shell", () => {
    expect(buildAntigravityCloudLaunchCommand("agy", ["--remote-agent"], "win32")).toBe(
      "agy --remote-agent",
    );
    expect(
      buildAntigravityCloudLaunchCommand("C:\\My Tools\\agy.exe", ["--remote-agent"], "win32"),
    ).toBe("& 'C:\\My Tools\\agy.exe' --remote-agent");
    expect(shellQuoteArg("/opt/my tools/agy", "linux")).toBe("'/opt/my tools/agy'");
    expect(shellQuoteArg("it's", "linux")).toBe("'it'\\''s'");
  });

  it("opens with clone plus checkout for Antigravity remote", () => {
    const preamble = antigravityCloudOpeningPreamble(
      "t3code/cloud/abcd1234",
      null,
      "https://github.com/indkhan/ct3code.git",
    );
    expect(preamble).toContain(
      "git clone https://github.com/indkhan/ct3code.git && cd ct3code && git fetch origin t3code/cloud/abcd1234 && git checkout -b t3code/cloud/abcd1234 FETCH_HEAD",
    );
    expect(preamble).toContain("push them to t3code/cloud/abcd1234 on origin");
    const withoutUrl = antigravityCloudOpeningPreamble("t3code/cloud/abcd1234", null, null);
    expect(withoutUrl).toContain("clone this repository first");
    expect(withoutUrl).toContain(
      "git fetch origin t3code/cloud/abcd1234 && git checkout -b t3code/cloud/abcd1234 FETCH_HEAD",
    );
    expect(withoutUrl).not.toContain("git clone https");
  });

  it("parses conversation ids and repo names from remote output and URLs", () => {
    expect(parseAntigravityConversationId("Conversation ID: conv-abc12345\n")).toBe(
      "conv-abc12345",
    );
    expect(parseAntigravityConversationId("agy --remote-agent --conversation=xyz789")).toBe(
      "xyz789",
    );
    expect(parseAntigravityConversationId("nothing here")).toBeNull();
    expect(remoteRepoNameFromUrl("https://github.com/indkhan/ct3code.git")).toBe("ct3code");
    expect(remoteRepoNameFromUrl("git@github.com:indkhan/ct3code.git")).toBe("ct3code");
    expect(remoteRepoNameFromUrl("https://github.com/indkhan/ct3code/")).toBe("ct3code");
  });

  it("declares honest provider-cloud capabilities", () => {
    expect(ANTIGRAVITY_CLOUD_DRIVER_KIND).toBe("antigravity-cloud");
    expect(ANTIGRAVITY_CLOUD_TERMINAL_ID).toBe("term-1");
    expect(AntigravityCloudProviderCapabilitiesV2.executionLocation).toBe("provider-cloud");
    expect(AntigravityCloudProviderCapabilitiesV2.parentDriver).toBe("antigravity");
    expect(AntigravityCloudProviderCapabilitiesV2.turns.supportsInterrupt).toBe(true);
    expect(AntigravityCloudProviderCapabilitiesV2.turns.terminalStatusQuality).toBe("weak");
    expect(AntigravityCloudProviderCapabilitiesV2.checkpointing).toMatchObject({
      appCanCheckpointFilesystem: false,
      providerCanRollbackConversation: false,
    });
    expect(AntigravityCloudProviderCapabilitiesV2.threads.canForkThread).toBe(false);
    expect(AntigravityCloudProviderCapabilitiesV2.subagents.supportsSubagents).toBe(false);
    expect(antigravityCloudOutputReady("remote · CLI Project · ? for shortcuts")).toBe(true);
    expect(antigravityCloudOutputReady("plain shell output")).toBe(false);
  });
});

interface FakeTerminalSession {
  threadId: string;
  terminalId: string;
  cwd: string;
  status: "running" | "exited";
  hasRunningSubprocess: boolean;
  label: string;
  writes: Array<string>;
}

function makeFakeTerminalManager(options: { readonly conversationId?: string | null }) {
  const sessions = new Map<string, FakeTerminalSession>();
  const listeners = new Set<(event: TerminalEvent) => Effect.Effect<void>>();
  const keyOf = (threadId: string, terminalId: string) => `${threadId}\u0000${terminalId}`;
  const writeWaiters: Array<{
    readonly predicate: (data: string) => boolean;
    readonly done: Deferred.Deferred<void>;
  }> = [];

  const emit = (event: TerminalEvent) =>
    Effect.forEach([...listeners], (listener) => listener(event), { discard: true });

  const snapshotOf = (session: FakeTerminalSession): TerminalSessionSnapshot => ({
    threadId: session.threadId,
    terminalId: session.terminalId,
    cwd: session.cwd,
    worktreePath: null,
    status: session.status,
    pid: 424242,
    history: "",
    exitCode: null,
    exitSignal: null,
    label: session.hasRunningSubprocess ? session.label : "Terminal",
    updatedAt: "2026-12-15T00:00:00.000Z",
    cols: 120,
    rows: 30,
  });
  const summaryOf = (session: FakeTerminalSession): TerminalSummary => ({
    threadId: session.threadId,
    terminalId: session.terminalId,
    cwd: session.cwd,
    worktreePath: null,
    status: session.status,
    pid: 424242,
    exitCode: null,
    exitSignal: null,
    hasRunningSubprocess: session.hasRunningSubprocess,
    label: session.hasRunningSubprocess ? session.label : "Terminal",
    updatedAt: "2026-12-15T00:00:00.000Z",
  });

  const service = terminals.TerminalManager.of({
    open: (input) =>
      Effect.sync(() => {
        const key = keyOf(input.threadId, input.terminalId);
        const existing = sessions.get(key);
        if (existing !== undefined && existing.status !== "exited") return snapshotOf(existing);
        const session: FakeTerminalSession = existing ?? {
          threadId: input.threadId,
          terminalId: input.terminalId,
          cwd: input.cwd,
          status: "running",
          hasRunningSubprocess: false,
          label: "Terminal",
          writes: [],
        };
        session.status = "running";
        sessions.set(key, session);
        return snapshotOf(session);
      }),
    getShell: () => Effect.die(new Error("unused")),
    attachStream: () => Effect.die(new Error("unused")),
    attachOutputStream: () => Stream.die(new Error("unused")),
    observeStream: () => Effect.die(new Error("unused")),
    resyncStream: () => Effect.die(new Error("unused")),
    write: (input) =>
      Effect.gen(function* () {
        const session = sessions.get(keyOf(input.threadId, input.terminalId));
        if (session === undefined) return;
        session.writes.push(input.data);
        for (const waiter of writeWaiters) {
          if (waiter.predicate(input.data)) {
            Deferred.doneUnsafe(waiter.done, Exit.void);
          }
        }
        if (input.data.includes("--remote-agent")) {
          session.hasRunningSubprocess = true;
          session.label = "agy";
          const conversationLine = options.conversationId
            ? `Conversation ID: ${options.conversationId}\r\n`
            : "";
          yield* emit({
            type: "output",
            threadId: session.threadId,
            terminalId: session.terminalId,
            data:
              "\u001b[36mremote · CLI Project (indkhan) · Gemini 4 Neon\u001b[0m\r\n" +
              conversationLine +
              "? for shortcuts\r\n",
          });
        }
      }),
    writeAuthorized: () => Effect.die(new Error("unused")),
    resize: () => Effect.void,
    clear: () => Effect.void,
    close: (input) =>
      Effect.gen(function* () {
        const key = keyOf(input.threadId, input.terminalId ?? ANTIGRAVITY_CLOUD_TERMINAL_ID);
        const session = sessions.get(key);
        if (session === undefined) return;
        session.status = "exited";
        session.hasRunningSubprocess = false;
        yield* emit({
          type: "closed",
          threadId: session.threadId,
          terminalId: session.terminalId,
        });
      }),
    closeOnSettle: () => Effect.void,
    closeIdle: () => Effect.void,
    hasActiveSubprocess: () => Effect.succeed(false),
    subscribe: (listener, registerCleanup) =>
      Effect.sync(() => {
        listeners.add(listener);
        const stop = () => {
          listeners.delete(listener);
        };
        registerCleanup?.(stop);
        return stop;
      }),
    listMetadata: Effect.sync(() => [...sessions.values()].map(summaryOf)),
    subscribeMetadata: () => Effect.sync(() => () => undefined),
  });

  return {
    service,
    emit,
    sessions,
    sessionFor: (threadId: string) => sessions.get(keyOf(threadId, ANTIGRAVITY_CLOUD_TERMINAL_ID)),
    waitForWrite: (predicate: (data: string) => boolean) =>
      Effect.gen(function* () {
        for (const session of sessions.values()) {
          if (session.writes.some(predicate)) return;
        }
        const done = yield* Deferred.make<void>();
        writeWaiters.push({ predicate, done });
        yield* Deferred.await(done);
      }),
  };
}

interface FakeSpawn {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

function makeFakeSpawner(spawns: Array<FakeSpawn>, lsRemoteOutputs: ReadonlyArray<string>) {
  let lsRemoteCall = 0;
  return ChildProcessSpawner.make((command) => {
    const args = ChildProcess.isStandardCommand(command)
      ? command.args.map((word) => String(word))
      : [];
    spawns.push({
      command: ChildProcess.isStandardCommand(command) ? command.command : "",
      args,
    });
    const stdoutFor = (text: string) =>
      text.length === 0 ? Stream.empty : Stream.make(new TextEncoder().encode(text));
    let stdout: Stream.Stream<Uint8Array> = Stream.empty;
    if (args[0] === "ls-remote") {
      const output = lsRemoteOutputs[Math.min(lsRemoteCall, lsRemoteOutputs.length - 1)] ?? "";
      lsRemoteCall += 1;
      stdout = stdoutFor(output);
    }
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(424243),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.never,
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout,
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
}

const threadId = ThreadId.make("thread:antigravity-cloud-test");
const providerSessionId = ProviderSessionId.make("provider-session:antigravity-cloud-test");
const instanceId = ProviderInstanceId.make("antigravity-cloud");
const modelSelection = { instanceId, model: "antigravity-test" } as const;
const BRANCH = "t3code/cloud/abcd1234";

const makeAppThread = (
  now: DateTime.Utc,
  overrides?: Partial<OrchestrationV2AppThread>,
): OrchestrationV2AppThread => ({
  createdBy: "user",
  creationSource: "web",
  id: threadId,
  projectId: ProjectId.make("project:antigravity-cloud-test"),
  title: "Antigravity remote test",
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
    providerDriver: ProviderDriverKind.make("antigravity-cloud"),
    branch: BRANCH,
    remoteUrl: "https://github.com/indkhan/ct3code.git",
    taskId: null,
    status: "starting",
  },
  ...overrides,
});

const lsRemote = (sha: string) => `${sha}\trefs/heads/${BRANCH}\n`;

function openAdapter(
  spawns: Array<FakeSpawn>,
  fakeTerminals: ReturnType<typeof makeFakeTerminalManager>,
  lsRemoteOutputs: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const adapter = yield* createAntigravityCloudAdapterV2(
      {
        instanceId,
        displayName: undefined,
        accentColor: undefined,
        environment: [],
        enabled: true,
        config: decodeAntigravitySettings({}),
      },
      { pollIntervalMs: 10, readyTimeoutMs: 5_000, livePromptDelayMs: 0 },
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(
            ChildProcessSpawner.ChildProcessSpawner,
            makeFakeSpawner(spawns, lsRemoteOutputs),
          ),
          Layer.succeed(terminals.TerminalManager, fakeTerminals.service),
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
    const interrupted = yield* Deferred.make<void>();
    const twoCompleted = yield* Deferred.make<void>();
    const cloudCompleted = yield* Deferred.make<void>();
    yield* session.events.pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          events.push(event);
          if (event.type === "turn.terminal") {
            Deferred.doneUnsafe(terminal, Exit.void);
            if (event.status === "interrupted") {
              Deferred.doneUnsafe(interrupted, Exit.void);
            }
            if (
              event.status === "completed" &&
              events.filter((seen) => seen.type === "turn.terminal" && seen.status === "completed")
                .length >= 2
            ) {
              Deferred.doneUnsafe(twoCompleted, Exit.void);
            }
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
    return {
      session,
      events,
      terminal,
      interrupted,
      twoCompleted,
      cloudCompleted,
      providerThread,
      runtimePolicy,
    };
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
  runId: RunId.make(`run:antigravity-cloud-test:${ordinal}`),
  runOrdinal: ordinal,
  providerTurnOrdinal: ordinal,
  attemptId: RunAttemptId.make(`attempt:antigravity-cloud-test:${ordinal}`),
  rootNodeId: NodeId.make(`node:antigravity-cloud-test:${ordinal}`),
  providerThread: thread,
  message: {
    messageId: MessageId.make(`message:antigravity-cloud-test:${ordinal}`),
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

it.live("launches agy in the live terminal and completes on the branch push", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawns: Array<FakeSpawn> = [];
      const fakeTerminals = makeFakeTerminalManager({ conversationId: "conv-abc12345" });
      const { session, events, terminal, cloudCompleted, providerThread } = yield* openAdapter(
        spawns,
        fakeTerminals,
        [lsRemote("aaa111"), lsRemote("aaa111"), lsRemote("bbb222")],
      );
      const now = yield* DateTime.now;
      yield* session.startTurn(turnInputFor("Fix the bug", 1, providerThread, makeAppThread(now)));
      yield* Deferred.await(terminal).pipe(Effect.timeout("10 seconds"));
      yield* Deferred.await(cloudCompleted).pipe(Effect.timeout("10 seconds"));

      const terminalSession = fakeTerminals.sessionFor(String(threadId));
      const launchWrites = (terminalSession?.writes ?? []).filter((data) =>
        data.includes("--remote-agent"),
      );
      expect(launchWrites).toHaveLength(1);
      expect(launchWrites[0]).not.toContain("--conversation=");
      expect(
        (terminalSession?.writes ?? []).some(
          (data) => data.includes(TERMINAL_BRACKETED_PASTE_START) && data.includes("Fix the bug"),
        ),
      ).toBe(true);
      expect(
        events.some(
          (event) =>
            event.type === "app_thread.created" &&
            event.appThread.providerCloud?.taskId === "conv-abc12345" &&
            event.appThread.providerCloud?.status === "running",
        ),
      ).toBe(true);
      expect(
        events.some(
          (event) =>
            event.type === "app_thread.created" &&
            event.appThread.providerCloud?.status === "completed",
        ),
      ).toBe(true);
      expect(
        events.some((event) => event.type === "turn.terminal" && event.status === "completed"),
      ).toBe(true);
      expect(
        events.some(
          (event) =>
            event.type === "message.updated" && event.message.text.includes("live terminal"),
        ),
      ).toBe(true);
    }),
  ),
);

it.live(
  "sends follow-ups into the live PTY, interrupts with Escape, and resumes by conversation",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const spawns: Array<FakeSpawn> = [];
        const fakeTerminals = makeFakeTerminalManager({ conversationId: "conv-abc12345" });
        const { session, events, interrupted, providerThread } = yield* openAdapter(
          spawns,
          fakeTerminals,
          [lsRemote("aaa111")],
        );
        const now = yield* DateTime.now;
        const resumedThread: OrchestrationV2ProviderThread = {
          ...providerThread,
          nativeThreadRef: {
            driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
            nativeId: "conv-abc12345",
            strength: "weak",
          },
          status: "idle",
        };
        const appThread = makeAppThread(now, {
          providerCloud: {
            providerDriver: ProviderDriverKind.make("antigravity-cloud"),
            branch: BRANCH,
            remoteUrl: "https://github.com/indkhan/ct3code.git",
            taskId: "conv-abc12345",
            status: "completed",
          },
        });
        yield* session.startTurn(turnInputFor("Follow up please", 2, resumedThread, appThread));
        yield* fakeTerminals
          .waitForWrite((data) => data.includes("Follow up please"))
          .pipe(Effect.timeout("10 seconds"));

        const terminalSession = fakeTerminals.sessionFor(String(threadId));
        const launchWrites = (terminalSession?.writes ?? []).filter((data) =>
          data.includes("--remote-agent"),
        );
        expect(launchWrites).toHaveLength(1);
        expect(launchWrites[0]).toContain("--conversation=conv-abc12345");

        const runningTurn = events.findLast(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "running",
        );
        if (runningTurn?.type !== "provider_turn.updated") {
          return yield* Effect.die(new Error("expected a running provider turn"));
        }
        yield* session.steerTurn({
          ...turnInputFor("Change direction", 2, resumedThread, appThread),
          providerTurnId: runningTurn.providerTurn.id,
        });
        expect(terminalSession?.writes.at(-1)).toContain("Change direction");
        yield* session.interruptTurn({
          providerThread: resumedThread,
          providerTurnId: runningTurn.providerTurn.id,
        });
        yield* Deferred.await(interrupted).pipe(Effect.timeout("10 seconds"));

        expect((terminalSession?.writes ?? []).some((data) => data === "\u001b")).toBe(true);
        expect(
          events.some((event) => event.type === "turn.terminal" && event.status === "interrupted"),
        ).toBe(true);
      }),
    ),
);

it.live("completes on manual mark-done without a branch push", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawns: Array<FakeSpawn> = [];
      const fakeTerminals = makeFakeTerminalManager({ conversationId: null });
      const { session, events, terminal, twoCompleted, providerThread } = yield* openAdapter(
        spawns,
        fakeTerminals,
        [lsRemote("aaa111")],
      );
      const now = yield* DateTime.now;
      yield* session.startTurn(
        turnInputFor("Answer only, no code", 1, providerThread, makeAppThread(now)),
      );
      yield* fakeTerminals
        .waitForWrite((data) => data.includes("Answer only, no code"))
        .pipe(Effect.timeout("10 seconds"));
      expect(signalAntigravityCloudTurnComplete(String(threadId))).toBe(true);
      yield* Deferred.await(terminal).pipe(Effect.timeout("10 seconds"));
      expect(
        events.some((event) => event.type === "turn.terminal" && event.status === "completed"),
      ).toBe(true);

      // The TUI is still live, so the next turn types into it instead of relaunching agy.
      yield* session.startTurn(
        turnInputFor("One more follow-up", 2, providerThread, makeAppThread(now)),
      );
      yield* fakeTerminals
        .waitForWrite((data) => data.includes("One more follow-up"))
        .pipe(Effect.timeout("10 seconds"));
      const terminalSession = fakeTerminals.sessionFor(String(threadId));
      expect(
        (terminalSession?.writes ?? []).filter((data) => data.includes("--remote-agent")),
      ).toHaveLength(1);
      for (const data of ["esc to can", "cel", "? for short", "cuts"]) {
        yield* fakeTerminals.emit({
          type: "output",
          threadId,
          terminalId: ANTIGRAVITY_CLOUD_TERMINAL_ID,
          data,
        });
      }
      yield* Deferred.await(twoCompleted).pipe(Effect.timeout("10 seconds"));
      expect(
        events.filter((event) => event.type === "turn.terminal" && event.status === "completed"),
      ).toHaveLength(2);
    }),
  ),
);
