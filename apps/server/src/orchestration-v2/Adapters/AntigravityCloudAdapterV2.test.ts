import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ANTIGRAVITY_DEFAULT_MODEL } from "@t3tools/contracts/model";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { AntigravitySettings } from "@t3tools/contracts/settings";
import {
  TERMINAL_BRACKETED_PASTE_START,
  type TerminalEvent,
  type TerminalSessionSnapshot,
  type TerminalSummary,
} from "@t3tools/contracts/terminal";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as NodeOS from "node:os";
import * as terminals from "../../terminal/Manager.ts";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import XtermHeadless from "@xterm/headless";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  ANTIGRAVITY_CLOUD_DRIVER_KIND,
  ANTIGRAVITY_CLOUD_TERMINAL_ID,
  AntigravityCloudProviderCapabilitiesV2,
  antigravityCloudOpeningPreamble,
  antigravityCloudOutputReady,
  antigravityScreenText,
  antigravityCloudTurnWorked,
  antigravityCloudTurnIdle,
  buildAntigravityCloudLaunchArgs,
  buildAntigravityCloudLaunchCommand,
  createAntigravityCloudAdapterV2,
  extractAntigravityCloudReply,
  parseAntigravityConversationId,
  parseAntigravityLogConversationId,
  parseAntigravityLogResumeStatus,
  remoteRepoNameFromUrl,
  resolveAntigravityCloudEffort,
  signalAntigravityCloudTurnComplete,
  shellQuoteArg,
  type AntigravityCloudAdapterV2Options,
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
    expect(buildAntigravityCloudLaunchArgs({ logFile: "/tmp/a.log" })).toEqual([
      "--remote-agent",
      "--log-file=/tmp/a.log",
    ]);
    expect(
      buildAntigravityCloudLaunchArgs({
        model: "gemini-4-neon",
        effort: "high",
        logFile: "/tmp/a.log",
      }),
    ).toEqual([
      "--remote-agent",
      "--model=gemini-4-neon",
      "--effort=high",
      "--log-file=/tmp/a.log",
    ]);
    expect(
      buildAntigravityCloudLaunchArgs({
        model: ANTIGRAVITY_DEFAULT_MODEL,
        effort: "invalid",
      }),
    ).toEqual(["--remote-agent"]);
    expect(
      buildAntigravityCloudLaunchArgs({
        taskId: "conv-abc123",
        model: "gemini-4-neon",
        effort: "high",
      }),
    ).toEqual(["--remote-agent", "--conversation=conv-abc123"]);
    expect(buildAntigravityCloudLaunchArgs({ project: "ct3" })).toContain("--project=ct3");
    expect(
      extractAntigravityCloudReply({
        output: "Antigravity CLI 1.6.3\nIntroducing Gemini\n? for shortcuts",
        prompt: "test",
      }),
    ).toBe("");
    expect(resolveAntigravityCloudEffort([{ id: "thought_level", value: "high" }])).toBe("high");
    expect(resolveAntigravityCloudEffort([{ id: "thought_level", value: "bogus" }])).toBeNull();
    expect(
      parseAntigravityLogConversationId(
        "I1218 server.go:1555] Created conversation 1526e0f6-01d3-4444-83ce-7ce461750588 (backend=REMOTE)",
      ),
    ).toBe("1526e0f6-01d3-4444-83ce-7ce461750588");
    expect(parseAntigravityLogConversationId("no id yet")).toBeNull();
    expect(
      parseAntigravityLogResumeStatus(
        'Resuming conversation c1701e76-c9bf-4e0f-9752-3d2486725f48\nWarming up the remote environment of conversation "" in project "p"',
        "c1701e76-c9bf-4e0f-9752-3d2486725f48",
      ),
    ).toBe("lost");
    expect(
      parseAntigravityLogResumeStatus(
        "Resuming conversation c1701e76-c9bf-4e0f-9752-3d2486725f48\nStreaming conversation c1701e76-c9bf-4e0f-9752-3d2486725f48",
        "c1701e76-c9bf-4e0f-9752-3d2486725f48",
      ),
    ).toBe("resumed");
    expect(
      parseAntigravityLogResumeStatus(
        "Resuming conversation c1701e76-c9bf-4e0f-9752-3d2486725f48\nCreated conversation c731ad57-bfdd-42aa-9d8f-211abc1784a6",
        "c1701e76-c9bf-4e0f-9752-3d2486725f48",
      ),
    ).toBe("lost");
    expect(
      parseAntigravityLogResumeStatus(
        "Resuming conversation c1701e76-c9bf-4e0f-9752-3d2486725f48",
        "c1701e76-c9bf-4e0f-9752-3d2486725f48",
      ),
    ).toBe("pending");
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
    expect(
      parseAntigravityConversationId("--conversation=e93229d7-5342-430\n1-b6f1-db80b856aeea"),
    ).toBeNull();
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

const FOOTER_IDLE = "remote · CLI Project (indkhan) · Gemini 4 Neon    ? for shortcuts";
const FOOTER_BUSY = "remote · CLI Project (indkhan) · Gemini 4 Neon    esc to cancel";
const INPUT_BOX = [
  "╭──────────────────────────────╮",
  "│ >                            │",
  "╰──────────────────────────────╯",
];

const FINISHED_TURN = [
  "> Reply with the current branch and the README heading",
  "",
  "⠋ Generating...",
  "Thought for 4s",
  "● Bash(git branch --show-current)",
  "  ⎿  t3code/cloud/abcd1234",
  "● Read(README.md)",
  "  ⎿  Read 120 lines",
  "● The current branch is `t3code/cloud/abcd1234` and the README heading is `# CT3 Code`.",
  "",
  "Read the README top to bottom; nothing else changed.",
  "",
  ...INPUT_BOX,
  FOOTER_IDLE,
].join("\n");

describe("Antigravity remote TUI reading", () => {
  it("reads the answer after the echoed prompt and drops tool calls and chrome", () => {
    expect(
      extractAntigravityCloudReply({
        output: FINISHED_TURN,
        prompt: "Reply with the current branch and the README heading",
      }),
    ).toBe(
      "The current branch is `t3code/cloud/abcd1234` and the README heading is `# CT3 Code`.\n\nRead the README top to bottom; nothing else changed.",
    );
  });

  it("starts at the last echo when redraws repeat the screen", () => {
    const output = [
      "> Reply with the current branch and the README heading",
      "⠙ Generating...",
      "● Bash(git branch --show-current)",
      ...INPUT_BOX,
      FOOTER_BUSY,
      "> Reply with the current branch and the README heading",
      "Thought for 6s",
      "● Bash(git branch --show-current)",
      "  ⎿  t3code/cloud/abcd1234",
      "● On branch `t3code/cloud/abcd1234`.",
      ...INPUT_BOX,
      FOOTER_IDLE,
    ].join("\n");
    expect(
      extractAntigravityCloudReply({
        output,
        prompt: "Reply with the current branch and the README heading",
      }),
    ).toBe("On branch `t3code/cloud/abcd1234`.");
  });

  it("finds a pasted multi-line prompt by its first line or its paste placeholder", () => {
    const answer = "● Cloned and checked out the branch.";
    const prompt =
      "CT3 Code started this session in Antigravity remote.\nBefore doing anything else";
    for (const echo of [
      "> CT3 Code started this session in Antigravity remote.",
      "> [Pasted text #1 +12 lines]",
    ]) {
      expect(
        extractAntigravityCloudReply({
          output: [echo, "⠹ Generating...", answer, FOOTER_IDLE].join("\n"),
          prompt,
        }),
      ).toBe("Cloned and checked out the branch.");
    }
  });

  it("returns nothing while only chrome has been drawn", () => {
    expect(
      extractAntigravityCloudReply({
        output: ["> Fix it", "⠋ Generating...", "Thought for 1s", FOOTER_BUSY].join("\n"),
        prompt: "Fix it",
      }),
    ).toBe("");
  });

  it("collapses back-to-back repeated lines when no prompt echo is on screen", () => {
    expect(
      extractAntigravityCloudReply({
        output: ["● Done.", "● Done.", "● It builds.", FOOTER_IDLE].join("\n"),
        prompt: "Build it",
      }),
    ).toBe("Done.\nIt builds.");
  });

  it("calls the turn idle only when the footer last said it is ready and no tasks remain", () => {
    expect(antigravityCloudTurnIdle(`${FOOTER_BUSY}\n${FOOTER_IDLE}`)).toBe(true);
    expect(antigravityCloudTurnIdle(`${FOOTER_IDLE}\n${FOOTER_BUSY}`)).toBe(false);
    expect(antigravityCloudTurnIdle("no footer yet")).toBe(false);
    expect(antigravityCloudTurnIdle("2 tasks running    ? for shortcuts")).toBe(false);
    expect(antigravityCloudTurnWorked(`${FOOTER_BUSY}\n${FOOTER_IDLE}`)).toBe(true);
    expect(antigravityCloudTurnWorked(FOOTER_IDLE)).toBe(false);
  });

  it("reads the redrawn agy screen: no idle while a task runs, reply after the last tool call", async () => {
    const screen = new XtermHeadless.Terminal({ cols: 120, rows: 30, allowProposedApi: true });
    const write = (data: string) => new Promise<void>((resolve) => screen.write(data, resolve));
    const rule = "\u2500".repeat(120);
    await write(
      `> Fix it\r\n  Cloning now.\r\n● Ran (git clone x) (ctrl+o to expand)\r\n${rule}\r\n`,
    );
    await write("esc to cancel        remote · Gemini · 1 task(s)");
    // agy repaints only the footer's left side when it hands off to a background task.
    await write("\r? for shortcuts");
    expect(antigravityCloudTurnIdle(antigravityScreenText(screen, true))).toBe(false);
    await write("\r\n  • Branch: main\r\n  ## Heading\r\n");
    await write("\u001b[2K? for shortcuts        remote · Gemini");
    expect(antigravityCloudTurnIdle(antigravityScreenText(screen, true))).toBe(true);
    expect(
      extractAntigravityCloudReply({ output: antigravityScreenText(screen), prompt: "Fix it" }),
    ).toBe("- Branch: main\n## Heading");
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

function makeFakeTerminalManager(options: {
  readonly conversationId?: string | null;
  readonly exitsAtLaunch?: boolean;
  readonly altScreen?: boolean;
  readonly onLaunch?: (input: {
    readonly command: string;
    readonly logFile: string | null;
  }) => Effect.Effect<void>;
}) {
  const sessions = new Map<string, FakeTerminalSession>();
  const listeners = new Set<(event: TerminalEvent) => Effect.Effect<void>>();
  let closeCount = 0;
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

  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- in-memory terminal fake for the cloud adapter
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
        if (input.data.includes("--remote-agent") && options.exitsAtLaunch) {
          yield* emit({
            type: "output",
            threadId: session.threadId,
            terminalId: session.terminalId,
            data: `PS C:\\repo> ${input.data}\nPS C:\\repo> `,
          });
          return;
        }
        if (input.data.includes("--remote-agent")) {
          session.hasRunningSubprocess = true;
          session.label = "agy";
          const logMatch = /--log-file=([^\s\r\n']+)/u.exec(input.data);
          if (options.onLaunch) {
            yield* options.onLaunch({
              command: input.data,
              logFile: logMatch?.[1] ?? null,
            });
          }
          const conversationLine = options.conversationId
            ? `Conversation ID: ${options.conversationId}\r\n`
            : "";
          yield* emit({
            type: "output",
            threadId: session.threadId,
            terminalId: session.terminalId,
            data:
              (options.altScreen ? "\u001b[?1049h" : "") +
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
        closeCount += 1;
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
    sessions,
    getCloseCount: () => closeCount,
    emitOutput: (threadId: string, data: string) =>
      emit({ type: "output", threadId, terminalId: ANTIGRAVITY_CLOUD_TERMINAL_ID, data }),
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
  adapterOptions?: AntigravityCloudAdapterV2Options,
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
      {
        pollIntervalMs: 10,
        readyTimeoutMs: 5_000,
        readyQuietMs: 50,
        livePromptDelayMs: 0,
        ...adapterOptions,
      },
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
  runtimePolicy: ProviderAdapter.ProviderAdapterRuntimePolicy.make({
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

it.live("never types the prompt into the shell when agy exits at launch", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fakeTerminals = makeFakeTerminalManager({ exitsAtLaunch: true });
      const { session, events, terminal, providerThread } = yield* openAdapter(
        [],
        fakeTerminals,
        [lsRemote("aaa111")],
        { readyTimeoutMs: 300 },
      );
      const now = yield* DateTime.now;
      yield* session
        .startTurn(turnInputFor("Remove-Item everything", 1, providerThread, makeAppThread(now)))
        .pipe(Effect.ignore);
      yield* Deferred.await(terminal).pipe(Effect.timeout("10 seconds"));

      const writes = fakeTerminals.sessionFor(String(threadId))?.writes ?? [];
      expect(writes.some((data) => data.includes("Remove-Item everything"))).toBe(false);
      expect(
        events.some((event) => event.type === "turn.terminal" && event.status === "failed"),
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
        expect(terminalSession?.writes.at(-1)?.endsWith("\u001bm")).toBe(true);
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
      expect(signalAntigravityCloudTurnComplete(String(threadId))).toBe(true);
      yield* Deferred.await(twoCompleted).pipe(Effect.timeout("10 seconds"));
      expect(
        events.filter((event) => event.type === "turn.terminal" && event.status === "completed"),
      ).toHaveLength(2);
    }),
  ),
);

const IDLE_OPTIONS: AntigravityCloudAdapterV2Options = {
  idlePollMs: 10,
  idleQuietMs: 60,
  idleMinMs: 0,
  idleGraceMs: 60_000,
};

const assistantTexts = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>) =>
  events.flatMap((event) =>
    event.type === "message.updated" && event.message.role === "assistant"
      ? [event.message.text]
      : [],
  );

it.live("posts the agent's reply and finishes the turn once the TUI is back at its prompt", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawns: Array<FakeSpawn> = [];
      const fakeTerminals = makeFakeTerminalManager({ conversationId: "conv-abc12345" });
      const { session, events, terminal, cloudCompleted, providerThread } = yield* openAdapter(
        spawns,
        fakeTerminals,
        [lsRemote("aaa111")],
        IDLE_OPTIONS,
      );
      const now = yield* DateTime.now;
      yield* session.startTurn(
        turnInputFor("Reply with the current branch", 1, providerThread, makeAppThread(now)),
      );
      yield* fakeTerminals
        .waitForWrite((data) => data.includes("Reply with the current branch"))
        .pipe(Effect.timeout("10 seconds"));
      yield* fakeTerminals.emitOutput(String(threadId), `${FOOTER_BUSY}\r\n`);
      yield* fakeTerminals.emitOutput(
        String(threadId),
        [
          "> CT3 Code started this session in Antigravity remote.",
          "Thought for 2s",
          "● Bash(git branch --show-current)",
          "  ⎿  t3code/cloud/abcd1234",
          "● You are on `t3code/cloud/abcd1234`.",
          FOOTER_IDLE,
          "",
        ].join("\r\n"),
      );
      yield* Deferred.await(terminal).pipe(Effect.timeout("10 seconds"));
      yield* Deferred.await(cloudCompleted).pipe(Effect.timeout("10 seconds"));

      const texts = assistantTexts(events);
      expect(texts.at(-1)).toBe("You are on `t3code/cloud/abcd1234`.");
      expect(texts.some((text) => text.includes("posts the agent's reply here"))).toBe(true);
      expect(
        events.some((event) => event.type === "turn.terminal" && event.status === "completed"),
      ).toBe(true);
    }),
  ),
);

it.live("re-attaches after a restart without sending the prompt again", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawns: Array<FakeSpawn> = [];
      const fakeTerminals = makeFakeTerminalManager({ conversationId: null });
      const { session, events, terminal, providerThread } = yield* openAdapter(
        spawns,
        fakeTerminals,
        [lsRemote("aaa111")],
        { ...IDLE_OPTIONS, idleQuietMs: 300 },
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
          status: "running",
        },
      });
      yield* session.startTurn(turnInputFor("Fix the bug", 1, resumedThread, appThread));
      yield* fakeTerminals
        .waitForWrite((data) => data.includes("--conversation=conv-abc12345"))
        .pipe(Effect.timeout("10 seconds"));
      // The resumed conversation prints its history before the prompt returns.
      yield* fakeTerminals.emitOutput(
        String(threadId),
        ["> Fix the bug", "● The bug is fixed.", FOOTER_IDLE, ""].join("\r\n"),
      );
      yield* Deferred.await(terminal).pipe(Effect.timeout("10 seconds"));

      const terminalSession = fakeTerminals.sessionFor(String(threadId));
      expect((terminalSession?.writes ?? []).some((data) => data.includes("Fix the bug"))).toBe(
        false,
      );
      expect(
        (terminalSession?.writes ?? []).filter((data) => data.includes("--remote-agent")),
      ).toHaveLength(1);
      const texts = assistantTexts(events);
      expect(texts.some((text) => text.includes("CT3 Code restarted"))).toBe(true);
      expect(texts.at(-1)).toBe("The bug is fixed.");
      expect(
        events.some((event) => event.type === "turn.terminal" && event.status === "completed"),
      ).toBe(true);
    }),
  ),
);

it.live(
  "keeps reusing a live alt-screen TUI when the subprocess label flickers, and closes an orphaned agy before relaunching",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const spawns: Array<FakeSpawn> = [];
        const fakeTerminals = makeFakeTerminalManager({
          conversationId: "conv-abc12345",
          altScreen: true,
        });
        const { session, terminal, twoCompleted, providerThread } = yield* openAdapter(
          spawns,
          fakeTerminals,
          [lsRemote("aaa111")],
        );
        const now = yield* DateTime.now;
        yield* session.startTurn(
          turnInputFor("First prompt", 1, providerThread, makeAppThread(now)),
        );
        yield* fakeTerminals
          .waitForWrite((data) => data.includes("First prompt"))
          .pipe(Effect.timeout("10 seconds"));
        expect(signalAntigravityCloudTurnComplete(String(threadId))).toBe(true);
        yield* Deferred.await(terminal).pipe(Effect.timeout("10 seconds"));

        // Simulate Windows TerminalManager picking a non-agy child label (e.g. conhost) while agy stays live.
        const terminalSession = fakeTerminals.sessionFor(String(threadId));
        if (terminalSession) terminalSession.label = "conhost";

        const secondThread: OrchestrationV2ProviderThread = {
          ...providerThread,
          nativeThreadRef: {
            driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
            nativeId: "conv-abc12345",
            strength: "weak",
          },
          status: "idle",
        };
        const secondAppThread = makeAppThread(now, {
          providerCloud: {
            providerDriver: ProviderDriverKind.make("antigravity-cloud"),
            branch: BRANCH,
            remoteUrl: "https://github.com/indkhan/ct3code.git",
            taskId: "conv-abc12345",
            status: "completed",
          },
        });
        yield* session.startTurn(turnInputFor("Second prompt", 2, secondThread, secondAppThread));
        yield* fakeTerminals
          .waitForWrite((data) => data.includes("Second prompt"))
          .pipe(Effect.timeout("10 seconds"));
        expect(
          (terminalSession?.writes ?? []).filter((data) => data.includes("--remote-agent")),
        ).toHaveLength(1);
        expect(signalAntigravityCloudTurnComplete(String(threadId))).toBe(true);
        yield* Deferred.await(twoCompleted).pipe(Effect.timeout("10 seconds"));

        // A brand-new adapter session seeing an orphaned live agy in term-1 must close it before launching again.
        if (terminalSession) {
          terminalSession.hasRunningSubprocess = true;
          terminalSession.label = "agy";
        }
        const reopened = yield* openAdapter([], fakeTerminals, [lsRemote("aaa111")]);
        yield* reopened.session.startTurn(
          turnInputFor("After reopen", 3, reopened.providerThread, makeAppThread(now)),
        );
        yield* fakeTerminals
          .waitForWrite((data) => data.includes("After reopen"))
          .pipe(Effect.timeout("10 seconds"));
        expect(fakeTerminals.getCloseCount()).toBe(1);
        expect(signalAntigravityCloudTurnComplete(String(threadId))).toBe(true);
        yield* Deferred.await(reopened.terminal).pipe(Effect.timeout("10 seconds"));
      }),
    ),
);

it.live(
  "fails with ProviderCloudSessionLostError when a resumed remote conversation silently falls back to empty",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fakeTerminals = makeFakeTerminalManager({
          conversationId: null,
          onLaunch: ({ logFile }) => {
            if (!logFile) return Effect.void;
            return fs
              .writeFileString(
                logFile,
                [
                  "I1230 18:34:57.598041 1 common.go:538] Resuming conversation c1701e76-c9bf-4e0f-9752-3d2486725f48",
                  'I1230 18:35:12.033998 1056 server_cloud.go:679] Warming up the remote environment of conversation "" in project "932c43fc-4f64-4a99-9b3d-5b798e781d05"',
                ].join("\n"),
              )
              .pipe(Effect.ignore);
          },
        });
        const { session, providerThread } = yield* openAdapter(
          [],
          fakeTerminals,
          [lsRemote("aaa111")],
          { resumeVerifyTimeoutMs: 1_000 },
        );
        const now = yield* DateTime.now;
        const resumedThread: OrchestrationV2ProviderThread = {
          ...providerThread,
          nativeThreadRef: {
            driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
            nativeId: "c1701e76-c9bf-4e0f-9752-3d2486725f48",
            strength: "weak",
          },
          status: "idle",
        };
        const appThread = makeAppThread(now, {
          providerCloud: {
            providerDriver: ProviderDriverKind.make("antigravity-cloud"),
            branch: BRANCH,
            remoteUrl: "https://github.com/indkhan/ct3code.git",
            taskId: "c1701e76-c9bf-4e0f-9752-3d2486725f48",
            status: "completed",
          },
        });
        const exit = yield* Effect.exit(
          session.startTurn(turnInputFor("Follow up on lost conv", 2, resumedThread, appThread)),
        );
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          const err = Cause.squash(exit.cause) as {
            readonly _tag?: string;
            readonly cause?: { readonly _tag?: string };
          };
          expect(err?._tag).toBe("ProviderAdapterTurnStartError");
          expect(err?.cause?._tag).toBe("ProviderCloudSessionLostError");
        }
        expect(fakeTerminals.getCloseCount()).toBe(1);
        const writes = fakeTerminals.sessionFor(String(threadId))?.writes ?? [];
        expect(writes.some((data) => data.includes("Follow up on lost conv"))).toBe(false);
        const logPath = path.join(
          NodeOS.tmpdir(),
          "t3code-antigravity-cloud",
          `${String(threadId).replaceAll(/[^\w-]+/gu, "_")}.log`,
        );
        expect(yield* fs.exists(logPath)).toBe(false);
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
);
