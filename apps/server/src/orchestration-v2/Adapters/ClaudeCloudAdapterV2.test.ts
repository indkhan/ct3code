import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  type RuntimeRequestId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ClaudeSettings } from "@t3tools/contracts/settings";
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
  buildClaudeCloudFollowUpArgs,
  CLAUDE_CLOUD_DRIVER_KIND,
  claudeCloudOpeningPreamble,
  cloudAdvancedRef,
  cloudBranchAdvanced,
  createClaudeCloudAdapterV2,
  formatCloudBranchSummary,
  isCloudReattachTurn,
  parseClaudeCloudJsonResult,
  parseClaudeCloudPtyOutput,
  parseLsRemoteRefs,
  signalClaudeCloudTurnComplete,
  stripAnsiCodes,
} from "./ClaudeCloudAdapterV2.ts";

const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);

describe("Claude cloud result summaries", () => {
  const baseline = new Map([["refs/heads/t3code/cloud/abcd1234", "aaa111"]]);

  it("picks the ref the cloud turn moved", () => {
    expect(
      cloudAdvancedRef({
        baseline,
        next: new Map([["refs/heads/t3code/cloud/abcd1234", "bbb222"]]),
        branch: "t3code/cloud/abcd1234",
      }),
    ).toBe("refs/heads/t3code/cloud/abcd1234");
    expect(
      cloudAdvancedRef({
        baseline,
        next: new Map([
          ["refs/heads/t3code/cloud/abcd1234", "aaa111"],
          ["refs/heads/claude/fix-zz", "ccc333"],
        ]),
        branch: "t3code/cloud/abcd1234",
      }),
    ).toBeUndefined();
    expect(cloudAdvancedRef({ baseline, next: baseline, branch: "t3code/cloud/abcd1234" })).toBe(
      undefined,
    );
  });

  it("formats commits and a diffstat, keeping the totals line when the list is long", () => {
    const files = Array.from({ length: 40 }, (_, index) => ` src/file-${index}.ts | 2 +-`);
    const text = formatCloudBranchSummary({
      branch: "claude/fix-zz",
      commits: [{ sha: "abc1234", subject: "Fix the bug" }],
      diffStat: [...files, " 40 files changed, 40 insertions(+), 40 deletions(-)"].join("\n"),
      files: { changes: [], diff: "" },
    });
    expect(text).toContain('Pushed "Fix the bug" (`abc1234`) to `claude/fix-zz`.');
    expect(text).toContain("40 files changed, 40 insertions(+), 40 deletions(-)");
    expect(text).not.toContain("file-39.ts");
  });

  it("treats a turn that starts on a running task as a restart re-attach", () => {
    const cloud = (status: "starting" | "running" | "completed", taskId: string | null) => ({
      providerCloud: {
        providerDriver: CLAUDE_CLOUD_DRIVER_KIND,
        branch: null,
        remoteUrl: null,
        taskId,
        status,
      },
    });
    expect(isCloudReattachTurn(cloud("running", "session_abc123"))).toBe(true);
    const running = {
      ...cloud("running", "session_abc123").providerCloud,
      runId: RunId.make("previous"),
    };
    expect(isCloudReattachTurn({ providerCloud: running }, "next")).toBe(false);
    expect(isCloudReattachTurn({ providerCloud: running }, "previous")).toBe(true);
    expect(isCloudReattachTurn(cloud("running", null))).toBe(false);
    expect(isCloudReattachTurn(cloud("completed", "session_abc123"))).toBe(false);
    expect(isCloudReattachTurn(cloud("starting", null))).toBe(false);
    expect(isCloudReattachTurn({})).toBe(false);
  });
});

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
    expect(buildClaudeCloudFollowUpArgs({ taskId: "session_xyz" })).toEqual([
      "-p",
      "--cloud",
      "session_xyz",
      "--output-format",
      "json",
    ]);
  });

  it("only detects pushes to the assigned branch", () => {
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
    ).toBe(false);
  });

  // Claude cloud starts on its own claude/ branch, so the session must check out T3's.
  it("checks out the pushed branch before the task", () => {
    const preamble = claudeCloudOpeningPreamble("t3code/cloud/abcd1234");
    expect(preamble).toContain("git checkout -B t3code/cloud/abcd1234 FETCH_HEAD");
    expect(preamble).toContain("push them to t3code/cloud/abcd1234 on origin");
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

const TRUST_PROMPT = "Trust this repository?\r\n ❯ No, exit\r\n   Yes, I trust this repository";

/** Claude's trust prompt: starts on No, and creates the session only once Yes is confirmed. */
function makeTrustPromptPty(written: Array<string>): PtyAdapter.PtyProcess {
  let onData = (_data: string): void => undefined;
  let onExit = (_event: PtyAdapter.PtyExitEvent): void => undefined;
  let onYes = false;
  return {
    pid: 424243,
    write: (data) => {
      written.push(String(data));
      if (data === "\u001b[B") {
        onYes = !onYes;
        onData(
          onYes
            ? "   No, exit\r\n ❯ Yes, I trust this repository"
            : " ❯ No, exit\r\n   Yes, I trust this repository",
        );
      } else if (data === "\r") {
        if (onYes) onData(ANSI_PTY_OUTPUT);
        onExit({ exitCode: onYes ? 0 : 1, signal: null });
      }
    },
    resize: () => undefined,
    kill: () => onExit({ exitCode: 1, signal: null }),
    onData: (callback) => {
      onData = callback;
      callback(TRUST_PROMPT);
      return () => undefined;
    },
    onExit: (callback) => {
      onExit = callback;
      return () => undefined;
    },
  };
}

function makeFakePtyAdapter(
  spawns: Array<PtyAdapter.PtySpawnInput>,
  spawnProcess?: () => PtyAdapter.PtyProcess,
) {
  return PtyAdapter.PtyAdapter.of({
    spawn: (input) =>
      Effect.sync(() => {
        spawns.push(input);
        if (spawnProcess !== undefined) return spawnProcess();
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

interface FakeGitOutputs {
  /** What `refs/remotes/origin/<branch>` resolves to on this machine. */
  readonly trackedSha?: string;
  readonly log?: string;
  readonly diffStat?: string;
  readonly nameStatus?: string;
}

/** Pages in reading order, or the page to show after that many messages were sent. */
type FakeTranscript = ReadonlyArray<string> | ((messagesSent: number) => string);

function makeFakeSpawner(
  spawns: Array<FakeSpawn>,
  lsRemoteOutputs: ReadonlyArray<string>,
  git: FakeGitOutputs = {},
  transcript: FakeTranscript = [],
) {
  let transcriptCall = 0;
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
    if (args[0] === "rev-parse" && args[1] === "--verify") {
      stdout = stdoutFor(git.trackedSha === undefined ? "" : `${git.trackedSha}\n`);
    } else if (args[0] === "log") {
      stdout = stdoutFor(git.log ?? "");
    } else if (args[0] === "diff" && args[1] === "--name-status") {
      stdout = stdoutFor(git.nameStatus ?? "");
    } else if (args[0] === "diff") {
      stdout = stdoutFor(git.diffStat ?? "");
    } else if (args[0] === "rev-parse") {
      stdout = stdoutFor("/repo\n");
    } else if (args[0] === "ls-remote") {
      const output = lsRemoteOutputs[Math.min(lsRemoteCall, lsRemoteOutputs.length - 1)] ?? "";
      lsRemoteCall += 1;
      stdout = stdoutFor(output);
    } else if (args[0] === "--model") {
      const page =
        typeof transcript === "function"
          ? transcript(spawns.filter((spawn) => spawn.args[0] === "-p").length)
          : transcript[transcriptCall++];
      stdout = stdoutFor(
        page === undefined
          ? ""
          : `${JSON.stringify({
              type: "user",
              message: {
                content: [{ type: "tool_result", content: [{ type: "text", text: page }] }],
              },
            })}\n`,
      );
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
  git?: FakeGitOutputs,
  transcript?: FakeTranscript,
  spawnPty?: () => PtyAdapter.PtyProcess,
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
            makeFakeSpawner(spawns, lsRemoteOutputs, git, transcript),
          ),
          Layer.succeed(PtyAdapter.PtyAdapter, makeFakePtyAdapter(ptySpawns, spawnPty)),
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
    const cloudCompleted = yield* Deferred.make<void>();
    const sent = yield* Deferred.make<void>();
    const asked = yield* Deferred.make<RuntimeRequestId>();
    yield* session.events.pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          events.push(event);
          if (
            event.type === "app_thread.created" &&
            event.appThread.providerCloud?.status === "running"
          )
            Deferred.doneUnsafe(sent, Exit.void);
          if (event.type === "runtime_request.updated") {
            Deferred.doneUnsafe(asked, Exit.succeed(event.runtimeRequest.id));
          }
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
    return {
      session,
      events,
      terminal,
      cloudCompleted,
      sent,
      asked,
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
  runtimePolicy: ProviderAdapter.ProviderAdapterRuntimePolicy.make({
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
      expect(ptySpawns[0]?.args?.slice(0, 3)).toEqual(["--model", "claude-test", "--cloud"]);
      expect(ptySpawns[0]?.args?.[3]).toContain("t3code/cloud/abcd1234");
      expect(ptySpawns[0]?.args?.[3]).toMatch(/Fix the bug$/);
      expect(ptySpawns[0]?.cwd).toContain(".t3-cloud-");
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

it.live.each([
  { answer: "Yes, trust it", keys: ["\u001b[B", "\r"], status: "completed" },
  { answer: "No", keys: [], status: "failed" },
])("trusts a repository only when the user answers yes: $answer", ({ answer, keys, status }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const written: Array<string> = [];
      const { session, events, terminal, asked, providerThread } = yield* openAdapter(
        [],
        [],
        [lsRemote("aaa111"), lsRemote("aaa111"), lsRemote("bbb222")],
        undefined,
        undefined,
        () => makeTrustPromptPty(written),
      );
      const now = yield* DateTime.now;
      yield* session.startTurn(turnInputFor("Fix the bug", 1, providerThread, makeAppThread(now)));
      const requestId = yield* Deferred.await(asked).pipe(Effect.timeout("10 seconds"));
      expect(written).toEqual([]);
      yield* session.respondToRuntimeRequest({ requestId, answers: { trust: answer } });
      yield* Deferred.await(terminal).pipe(Effect.timeout("10 seconds"));

      expect(written).toEqual(keys);
      expect(events.findLast((event) => event.type === "turn.terminal")).toMatchObject({ status });
      expect(
        events.findLast((event) => event.type === "runtime_request.updated")?.runtimeRequest,
      ).toMatchObject({ status: "resolved", answers: { trust: answer } });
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
          remoteUrl: "https://github.com/acme/storefront.git",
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
      expect(claudeSpawns[1]?.args.slice(0, 3)).toEqual(["-p", "--cloud", "session_abc123"]);
      expect(claudeSpawns[0]?.args).toEqual([
        "-p",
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

const assistantTexts = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>) =>
  events.flatMap((event) =>
    event.type === "message.updated" && event.message.role === "assistant"
      ? [event.message.text]
      : [],
  );

it.live("posts the pushed commits and diffstat when the branch lands", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawns: Array<FakeSpawn> = [];
      const ptySpawns: Array<PtyAdapter.PtySpawnInput> = [];
      const { session, events, terminal, providerThread } = yield* openAdapter(
        spawns,
        ptySpawns,
        [lsRemote("aaa111"), lsRemote("aaa111"), lsRemote("bbb222")],
        {
          log: "abc1234\tFix the bug\n",
          diffStat: " src/a.ts | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)\n",
          nameStatus: "M\0src/a.ts\0",
        },
      );
      const now = yield* DateTime.now;
      yield* session.startTurn(turnInputFor("Fix the bug", 1, providerThread, makeAppThread(now)));
      yield* Deferred.await(terminal).pipe(Effect.timeout("10 seconds"));

      const summary = assistantTexts(events).at(-1) ?? "";
      expect(summary).toContain('Pushed "Fix the bug" (`abc1234`) to `t3code/cloud/abcd1234`.');
      expect(summary).toContain("1 file changed, 1 insertion(+), 1 deletion(-)");
      expect(
        events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "file_change"
            ? [event.turnItem.changes]
            : [],
        ),
      ).toEqual([[{ operation: "update", path: "src/a.ts" }]]);
      // The summary reads from the sha the turn began at, not from a guess.
      expect(
        spawns.some((spawn) => spawn.args[0] === "log" && spawn.args.includes("aaa111..bbb222")),
      ).toBe(true);
    }),
  ),
);

const page = (first: string, last: string, ...rows: ReadonlyArray<string>) =>
  [...rows, `[no more pages · first ${first} · last ${last}]`].join("\n\n");

it.live("shows the session's own replies and tool calls, and ends with its turn", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawns: Array<FakeSpawn> = [];
      const { session, events, terminal, providerThread } = yield* openAdapter(
        spawns,
        [],
        [lsRemote("aaa111")],
        undefined,
        [
          page("e0", "e0", "[turn ended 2026-12-24 00:01 UTC]"),
          page(
            "e1",
            "e2",
            "[message to Claude 2026-12-24 00:02 UTC]\n  Run the tests",
            '[Claude calls Bash 2026-12-24 00:02 UTC]\n  {"command":"npm test","description":"Run tests"}',
          ),
          page(
            "e3",
            "e6",
            "[tool error 2026-12-24 00:03 UTC]\n  Exit code 1\n  1 failed\n  [turn ended 2026-12-24 00:03 UTC]",
            "[Claude 2026-12-24 00:03 UTC]\n  One test fails.\n\n  - `a.test.ts`",
            "[turn ended 2026-12-24 00:03 UTC]",
          ),
        ],
      );
      const now = yield* DateTime.now;
      const appThread = makeAppThread(now, {
        providerCloud: {
          providerDriver: CLAUDE_CLOUD_DRIVER_KIND,
          branch: BRANCH,
          remoteUrl: null,
          taskId: "session_abc123",
          status: "completed",
        },
      });
      yield* session.startTurn(turnInputFor("Run the tests", 2, providerThread, appThread));
      yield* Deferred.await(terminal).pipe(Effect.timeout("10 seconds"));

      expect(assistantTexts(events)).toEqual(["One test fails.\n\n- `a.test.ts`"]);
      const commands = events.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "command_execution"
          ? [event.turnItem]
          : [],
      );
      expect(commands.map(({ status }) => status)).toEqual(["running", "failed"]);
      expect(new Set(commands.map(({ id }) => id)).size).toBe(1);
      // Session text that looks like a label stays text, since only labels start a line.
      expect(commands[1]).toMatchObject({
        input: "npm test",
        exitCode: 1,
        output: "1 failed\n[turn ended 2026-12-24 00:03 UTC]",
      });
      expect(
        events.some(
          (event) =>
            event.type === "app_thread.created" &&
            event.appThread.providerCloud?.eventCursor === "e0",
        ),
      ).toBe(true);
    }),
  ),
);

it.live("asks the cloud agent to stop, and sends the next message once it has", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawns: Array<FakeSpawn> = [];
      const pages = [
        page("e0", "e0", "[turn ended 2026-12-24 00:01 UTC]"),
        page("e1", "e1", "[message to Claude 2026-12-24 00:02 UTC]\n  Run the tests"),
        page("e2", "e2", "[turn ended 2026-12-24 00:03 UTC]"),
        page(
          "e3",
          "e4",
          "[Claude 2026-12-24 00:04 UTC]\n  Linted.",
          "[turn ended 2026-12-24 00:04 UTC]",
        ),
      ];
      const { session, events, terminal, sent, cloudCompleted, providerThread } =
        yield* openAdapter(spawns, [], [lsRemote("aaa111")], undefined, (sends) => pages[sends]!);
      const appThread = makeAppThread(yield* DateTime.now, {
        providerCloud: {
          providerDriver: CLAUDE_CLOUD_DRIVER_KIND,
          branch: BRANCH,
          remoteUrl: null,
          taskId: "session_abc123",
          status: "completed",
        },
      });
      yield* session.startTurn(turnInputFor("Run the tests", 2, providerThread, appThread));
      yield* Deferred.await(sent).pipe(Effect.timeout("10 seconds"));
      const running = events.findLast((event) => event.type === "provider_turn.updated");
      if (running?.type !== "provider_turn.updated") {
        return yield* Effect.die(new Error("expected a running provider turn"));
      }
      yield* session.interruptTurn({ providerThread, providerTurnId: running.providerTurn.id });
      yield* Deferred.await(terminal).pipe(Effect.timeout("10 seconds"));
      yield* session.startTurn(turnInputFor("Now lint", 3, providerThread, appThread));
      yield* Deferred.await(cloudCompleted).pipe(Effect.timeout("10 seconds"));

      expect(spawns.filter((spawn) => spawn.args[0] === "-p")).toHaveLength(3);
      expect(assistantTexts(events)).toEqual(["Linted."]);
    }),
  ),
);

it.live("says plainly that nothing was pushed when the turn is marked done", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawns: Array<FakeSpawn> = [];
      const ptySpawns: Array<PtyAdapter.PtySpawnInput> = [];
      const { session, events, terminal, providerThread } = yield* openAdapter(spawns, ptySpawns, [
        lsRemote("aaa111"),
      ]);
      const now = yield* DateTime.now;
      const appThread = makeAppThread(now, {
        providerCloud: {
          providerDriver: CLAUDE_CLOUD_DRIVER_KIND,
          branch: BRANCH,
          remoteUrl: "https://github.com/acme/storefront.git",
          taskId: "session_abc123",
          status: "completed",
        },
      });
      yield* session.startTurn(turnInputFor("Just answer", 2, providerThread, appThread));
      expect(signalClaudeCloudTurnComplete(threadId)).toBe(true);
      yield* Deferred.await(terminal).pipe(Effect.timeout("10 seconds"));
      const note = assistantTexts(events).at(-1) ?? "";
      expect(note).toContain("finished this turn without pushing new commits");
      expect(note).toContain("[claude.ai](https://claude.ai/code/session_abc123)");
    }),
  ),
);

it.live("re-attaches after a restart by watching the branch, never relaunching the task", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawns: Array<FakeSpawn> = [];
      const ptySpawns: Array<PtyAdapter.PtySpawnInput> = [];
      const { session, events, terminal, cloudCompleted, providerThread } = yield* openAdapter(
        spawns,
        ptySpawns,
        // The branch moved while the server was down: origin is past what this machine tracked.
        [lsRemote("bbb222")],
        { trackedSha: "aaa111", log: "abc1234\tFix the bug\n" },
      );
      const now = yield* DateTime.now;
      const appThread = makeAppThread(now, {
        providerCloud: {
          providerDriver: CLAUDE_CLOUD_DRIVER_KIND,
          branch: BRANCH,
          remoteUrl: "https://github.com/acme/storefront.git",
          taskId: "session_abc123",
          status: "running",
        },
      });
      const resumedThread: OrchestrationV2ProviderThread = {
        ...providerThread,
        nativeThreadRef: {
          driver: CLAUDE_CLOUD_DRIVER_KIND,
          nativeId: "session_abc123",
          strength: "strong",
        },
        status: "idle",
      };
      yield* session.startTurn(turnInputFor("Fix the bug", 1, resumedThread, appThread));
      yield* Deferred.await(terminal).pipe(Effect.timeout("10 seconds"));
      yield* Deferred.await(cloudCompleted).pipe(Effect.timeout("10 seconds"));

      expect(ptySpawns).toHaveLength(0);
      expect(spawns.filter((spawn) => spawn.args[0] === "-p")).toHaveLength(0);
      const texts = assistantTexts(events);
      expect(texts.at(-1)).toContain('Pushed "Fix the bug" (`abc1234`)');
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
    }),
  ),
);
