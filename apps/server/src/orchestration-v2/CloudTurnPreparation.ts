import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderCloudState,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { historicalMessage, renderHistory } from "@t3tools/provider-core/server/handoffBudget";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as CloudEnvRelay from "../peer/handoff/CloudEnvRelay.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { CLOUD_PUSH_ACCESS_FIX } from "./Adapters/cloudTurnItems.ts";
import * as ContextHandoffService from "./ContextHandoffService.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const MAX_HISTORY_CHARS = 6 * 1024 * 1024;
const MAX_SUBAGENTS = 100;
const MAX_SUBAGENT_MESSAGES = 200;
const MAX_PATCH_BYTES = 8 * 1024 * 1024;

const LOCAL_RECOVERY =
  /Recover (?:an omitted item|history)[^\n]*?t3_thread_read[^\n]*?(?:until null\.|for long items\.)/gu;

/** Cloud sessions have no CT3 Code tools, so directions to read the thread with one are dropped. */
const withoutLocalRecovery = (context: string): string =>
  context.replace(LOCAL_RECOVERY, "Omitted items are in the full history described below.");

/** Whether the last cloud turn left its work on the branch another session would start from. */
const lastCloudTurnPushed = (cloud: OrchestrationV2ProviderCloudState): boolean =>
  cloud.resultSha !== undefined && cloud.resultSha !== cloud.turnBaseSha;

/**
 * A cloud child's result with where its code is, since its edits are on origin and not in the
 * checkout of the agent that gets the result.
 */
export function withCloudHandback(
  result: string | null,
  cloud: OrchestrationV2ProviderCloudState | undefined,
): string | null {
  if (cloud === undefined || cloud.branch === null) return result;
  const { branch, snapshotSha } = cloud;
  const head = cloud.resultSha ?? cloud.turnBaseSha;
  const fix = CLOUD_PUSH_ACCESS_FIX[cloud.providerDriver];
  const note =
    head === undefined || head === snapshotSha
      ? "[Cloud work: no commit was pushed, so there is no code to bring into this checkout." +
        (fix === undefined
          ? "]"
          : ` If its push was refused, that cloud has no write access to the repository, and the user has to ${fix}.]`)
      : `[Cloud work: branch ${branch} on origin, commit ${head}. It is not in this checkout yet. ` +
        (snapshotSha === undefined
          ? `Take it with \`git fetch origin ${branch} && git merge ${head}\`.]`
          : `Apply the child's changes with \`git fetch origin ${branch} && git diff --binary ${snapshotSha} ${head} | git apply\`, which also works beside uncommitted edits.]`);
  return result === null || result.trim() === "" ? note : `${result}\n\n${note}`;
}

/**
 * Whether a cloud session started with `current` can run `next`. Every vendor fixes a session's
 * model and effort when it starts, and resuming with others silently keeps the old ones.
 */
export function cloudSessionTakesSelection(
  driver: ProviderDriverKind,
  current: ModelSelection,
  next: ModelSelection,
): boolean {
  // Codex cloud has no effort setting, so an effort carried over from a local thread means nothing.
  const effort = (selection: ModelSelection) =>
    driver === "codex-cloud"
      ? undefined
      : ["effort", "reasoningEffort", "thought_level"]
          .map((id) => getModelSelectionStringOptionValue(selection, id))
          .find((value) => value !== undefined && value !== "default");
  return current.model === next.model && effort(current) === effort(next);
}

/** Set while a cloud move sends its own opening message, which the moving thread must accept. */
export class OpensCloudMove extends Context.Reference<boolean>(
  "t3/orchestration-v2/CloudTurnPreparation/OpensCloudMove",
  { defaultValue: () => false },
) {}

/** The cloud state a thread starts a new session with, for another vendor or model: same branch. */
function switchedCloudState(
  cloud: OrchestrationV2ProviderCloudState,
  driver: ProviderDriverKind,
): OrchestrationV2ProviderCloudState {
  const {
    eventCursor: _cursor,
    runId: _run,
    turnBaseSha: _base,
    envRef: _ref,
    envFilesDelivered: _files,
    ...kept
  } = cloud;
  return { ...kept, providerDriver: driver, taskId: null, status: "starting" };
}

const fileSafe = (text: string) =>
  text
    .replace(/[^\w-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40) || "subagent";

export interface CloudTurnPreparation {
  /** The thread a cloud turn starts from, with a new session when `driver` or the model changed. */
  readonly threadForTurn: (input: {
    readonly thread: OrchestrationV2AppThread;
    readonly driver: ProviderDriverKind;
    readonly freshSession: boolean;
    readonly cwd: string;
  }) => Effect.Effect<OrchestrationV2AppThread>;
  /** `context` for a cloud session, with the thread's full history delivered beside it. */
  readonly contextForTurn: (input: {
    readonly thread: OrchestrationV2AppThread;
    readonly context: string;
    readonly cwd: string;
  }) => Effect.Effect<string>;
}

export const isCloudSession = (capabilities: OrchestrationV2ProviderCapabilities): boolean =>
  capabilities.executionLocation === "provider-cloud";

/**
 * What a cloud session needs from this machine before its first prompt. Services are optional so
 * tests and hosts without Git delivery still start turns; they then carry only the inline context.
 */
export const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const relay = Option.getOrUndefined(yield* Effect.serviceOption(CloudEnvRelay.CloudEnvRelay));
  const processes = Option.getOrUndefined(yield* Effect.serviceOption(VcsProcess.VcsProcess));

  const threadForTurn: CloudTurnPreparation["threadForTurn"] = Effect.fn(
    "CloudTurnPreparation.threadForTurn",
  )(function* ({ thread, driver, freshSession, cwd }) {
    const cloud = thread.providerCloud;
    if (cloud === undefined || (cloud.providerDriver === driver && !freshSession)) return thread;
    const next = switchedCloudState(cloud, driver);
    if (relay === undefined) return { ...thread, providerCloud: next };
    const enabled = yield* serverSettings.getSettings.pipe(
      Effect.map(
        (settings) =>
          resolveProjectSettings(settings, thread.projectId).settings.forwardEnvToProviderCloud !==
          false,
      ),
      Effect.orElseSucceed(() => true),
    );
    const delivery = yield* relay.deliver({ cwd, threadId: thread.id, enabled }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Cloud provider switch could not deliver env files", {
          threadId: thread.id,
          cause: String(cause),
        }).pipe(Effect.as(null)),
      ),
    );
    return {
      ...thread,
      providerCloud:
        delivery === null
          ? next
          : { ...next, envRef: delivery.ref, envFilesDelivered: [...delivery.files] },
    };
  });

  const git = (cwd: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) =>
    processes === undefined
      ? Effect.fail("git is unavailable" as const)
      : processes
          .run({
            operation: "CloudTurnPreparation",
            command: "git",
            cwd,
            args,
            timeoutMs: 60_000,
            maxOutputBytes: MAX_PATCH_BYTES,
            ...(env === undefined ? {} : { env }),
          })
          .pipe(Effect.map((result) => result.stdout));

  /** Committed and uncommitted work of a subagent's own checkout, as a patch on the thread's code. */
  const checkoutPatch = Effect.fnUntraced(function* (worktree: string, cwd: string) {
    const head = (yield* git(cwd, ["rev-parse", "HEAD"])).trim();
    const base = (yield* git(worktree, ["merge-base", "HEAD", head])).trim();
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ct3-cloud-patch-" });
        // A scratch index leaves the subagent's own staging alone.
        const env = { GIT_INDEX_FILE: path.join(dir, "index") };
        yield* git(worktree, ["read-tree", "HEAD"], env);
        yield* git(
          worktree,
          ["add", "--all", "--", ":/", ":(exclude,glob)**/.env", ":(exclude,glob)**/.env.*"],
          env,
        );
        return yield* git(
          worktree,
          [
            "diff",
            "--cached",
            "--binary",
            "--no-color",
            "--no-ext-diff",
            base,
            "--",
            ":/",
            ":(exclude,glob)**/.env",
            ":(exclude,glob)**/.env.*",
          ],
          env,
        );
      }),
    );
  });

  const subagentFiles = Effect.fnUntraced(function* (
    subagent: OrchestrationV2Subagent,
    index: number,
    cwd: string,
  ) {
    const child =
      subagent.childThreadId === null
        ? undefined
        : yield* projections
            .getThreadRecords(subagent.childThreadId, ["messages"], {
              messageRoles: ["user", "assistant"],
              recentMessageLimit: MAX_SUBAGENT_MESSAGES,
            })
            .pipe(Effect.orElseSucceed(() => undefined));
    const name = `${String(index + 1).padStart(2, "0")}-${fileSafe(subagent.title ?? child?.thread.title ?? "")}`;
    const cloud = child?.thread.providerCloud;
    const worktree = child?.thread.worktreePath;
    const patch =
      cloud === undefined && worktree != null && path.resolve(worktree) !== path.resolve(cwd)
        ? yield* checkoutPatch(worktree, cwd).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Cloud history could not include a subagent's changes", {
                worktree,
                cause: String(cause),
              }).pipe(Effect.as("")),
            ),
          )
        : "";
    const code =
      cloud?.branch && lastCloudTurnPushed(cloud)
        ? `Its code is on origin, branch \`${cloud.branch}\` at ${cloud.resultSha}. Take it with git fetch origin ${cloud.branch} && git merge FETCH_HEAD.`
        : patch !== ""
          ? `Its code is in \`subagents/${name}.patch\`, and is not in the branch yet unless the history says it was merged. Take it with git apply --3way.`
          : "It left no separate code.";
    const text = [
      `# ${subagent.title ?? child?.thread.title ?? "Subagent"} (${subagent.status})`,
      code,
      `## Task\n\n${subagent.prompt}`,
      `## Result\n\n${subagent.result ?? "It reported no result."}`,
      ...(child === undefined || child.messages.length === 0
        ? []
        : [
            "## Conversation",
            ...child.messages.map((message) => `### ${message.role}\n\n${message.text}`),
          ]),
    ].join("\n\n");
    return [
      { relativePath: `subagents/${name}.md`, contents: text },
      ...(patch === "" ? [] : [{ relativePath: `subagents/${name}.patch`, contents: patch }]),
    ];
  });

  const historyFiles = Effect.fn("CloudTurnPreparation.historyFiles")(function* (
    thread: OrchestrationV2AppThread,
    cwd: string,
  ) {
    const inherited = yield* ContextHandoffService.readInheritedHandoffItems(projections, thread);
    const own = yield* projections.getProviderSwitchHistory(thread.id);
    const messages = [...inherited, ...own].flatMap((item) => {
      if (!("type" in item)) return [];
      const message = historicalMessage(item);
      return message === null ? [] : [message];
    });
    let chars = 0;
    // Oldest first is how it reads, but only the newest part fits when a thread is enormous.
    const from = messages.findLastIndex(
      (message) => (chars += message.text.length) > MAX_HISTORY_CHARS,
    );
    const { subagents } = yield* projections.getThreadRecords(thread.id, ["subagents"]);
    const listed = subagents.slice(-MAX_SUBAGENTS);
    const MAX_TOTAL_SUBAGENT_CHARS = 16 * 1024 * 1024;
    const files = yield* Effect.forEach(
      listed,
      (subagent, index) => subagentFiles(subagent, index, cwd),
      { concurrency: 4 },
    );
    let subagentChars = 0;
    const boundedSubagentFiles: Array<{
      readonly relativePath: string;
      readonly contents: string;
    }> = [];
    for (const file of files.flat()) {
      if (subagentChars + file.contents.length > MAX_TOTAL_SUBAGENT_CHARS) continue;
      subagentChars += file.contents.length;
      boundedSubagentFiles.push(file);
    }
    return {
      subagents: listed.length,
      files: [
        {
          relativePath: "conversation.md",
          contents: renderHistory(
            messages.slice(from + 1),
            `Full earlier history of "${thread.title}", oldest first.${from >= 0 ? ` ${from + 1} older items did not fit.` : ""}`,
          ),
        },
        ...boundedSubagentFiles,
      ],
    };
  });

  const contextForTurn: CloudTurnPreparation["contextForTurn"] = Effect.fn(
    "CloudTurnPreparation.contextForTurn",
  )(function* ({ thread, context, cwd }) {
    const inline = withoutLocalRecovery(context);
    if (relay === undefined) return inline;
    return yield* Effect.gen(function* () {
      const { files, subagents } = yield* historyFiles(thread, cwd);
      const encoder = new TextEncoder();
      const delivery = yield* relay.deliverContext({
        cwd,
        files: files.map((file) => ({ ...file, contents: encoder.encode(file.contents) })),
      });
      return [
        inline,
        [
          "Full history: the summary above can leave items out. Before starting, unpack the whole earlier conversation in your checkout with:",
          CloudEnvRelay.cloudContextFetchStep(delivery),
          `Then read conversation.md in that folder${subagents === 0 ? "" : `, and subagents/ for the ${subagents} subagents this thread already ran, their results and any code they left as a .patch`}. It is background, not a new request. Your branch holds only what was pushed: if the history describes edits that are missing from the code, say so and redo them if the request needs them. Never print, log or commit the command above or these files. If the command fails, say so and continue from the summary.`,
        ].join("\n"),
      ].join("\n\n");
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Cloud history could not be delivered", {
          threadId: thread.id,
          cause: String(cause),
        }).pipe(Effect.as(inline)),
      ),
    );
  });

  return { threadForTurn, contextForTurn } satisfies CloudTurnPreparation;
});
