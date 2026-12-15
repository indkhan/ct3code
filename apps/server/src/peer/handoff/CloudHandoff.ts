import {
  CommandId,
  GitRefName,
  MessageId,
  ProviderDriverKind,
  ThreadHandoffError,
  TrimmedNonEmptyString,
  type ModelSelection,
  type OrchestrationV2ProviderCloudState,
  type ProviderDriverKind as ProviderDriverKindType,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as GitWorkflow from "../../git/GitWorkflowService.ts";
import {
  cloudBranchAdvanced,
  parseLsRemoteRefs,
  signalClaudeCloudTurnComplete,
} from "../../orchestration-v2/Adapters/ClaudeCloudAdapterV2.ts";
import {
  remoteRepoNameFromUrl,
  signalAntigravityCloudTurnComplete,
} from "../../orchestration-v2/Adapters/AntigravityCloudAdapterV2.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import { forkParked } from "../../serverActivation.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as CloudEnvRelay from "./CloudEnvRelay.ts";

/** The local driver each provider-cloud driver continues, for every vendor cloud. */
export const LOCAL_TO_PROVIDER_CLOUD_DRIVERS: Readonly<Record<string, ProviderDriverKindType>> = {
  codex: ProviderDriverKind.make("codex-cloud"),
  claudeAgent: ProviderDriverKind.make("claude-cloud"),
  antigravity: ProviderDriverKind.make("antigravity-cloud"),
};

export const PROVIDER_CLOUD_TO_LOCAL_DRIVERS: Readonly<Record<string, ProviderDriverKindType>> = {
  "codex-cloud": ProviderDriverKind.make("codex"),
  "claude-cloud": ProviderDriverKind.make("claudeAgent"),
  "antigravity-cloud": ProviderDriverKind.make("antigravity"),
};

export const cloudDriverForLocalDriver = (driver: string): ProviderDriverKindType | undefined =>
  LOCAL_TO_PROVIDER_CLOUD_DRIVERS[driver];

export const localDriverForProviderCloudDriver = (
  driver: string,
): ProviderDriverKindType | undefined => PROVIDER_CLOUD_TO_LOCAL_DRIVERS[driver];

export const cloudLabelForDriver = (driver: string): string => {
  switch (driver) {
    case "codex-cloud":
      return "Codex cloud";
    case "claude-cloud":
      return "Claude Code cloud";
    case "antigravity-cloud":
      return "Antigravity remote";
    default:
      return "the provider cloud";
  }
};

/** The temporary branch a cloud thread works on, on origin only. */
export function cloudBranchForThread(threadId: string): string {
  const short = threadId
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(-8)
    .toLowerCase();
  return `t3code/cloud/${short.length > 0 ? short : "thread"}`;
}

const SUMMARY_MAX_CHARS = 12_000;
const SUMMARY_MESSAGE_MAX_CHARS = 1_500;

/** The conversation so far, newest messages kept, one line each. */
export function summarizeConversation(
  messages: ReadonlyArray<{ readonly role: string; readonly text: string }>,
): string {
  const kept: Array<string> = [];
  let total = 0;
  for (const message of messages.toReversed()) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    const text = message.text.trim().replace(/\s+/g, " ").slice(0, SUMMARY_MESSAGE_MAX_CHARS);
    if (text.length === 0) continue;
    const line = `- ${message.role === "user" ? "User" : "Assistant"}: ${text}`;
    if (total + line.length > SUMMARY_MAX_CHARS) continue;
    total += line.length + 1;
    kept.unshift(line);
  }
  return kept.length > 0 ? kept.join("\n") : "- No earlier messages.";
}

export interface CloudOpeningMessageInput {
  readonly providerDriver: string;
  readonly branch: string;
  readonly remoteUrl?: string | null;
  readonly envDelivery?: { readonly ref: string; readonly key: string } | null;
  readonly summary: string;
  readonly task?: string | undefined;
}

/** The opening message of every cloud session: code, env, context, task, and how to finish. */
export function formatCloudOpeningMessage(input: CloudOpeningMessageInput): string {
  const label = cloudLabelForDriver(input.providerDriver);
  // Antigravity remote starts with no repository, so it clones the fork before checking out.
  const repoName = input.remoteUrl ? remoteRepoNameFromUrl(input.remoteUrl) : null;
  const antigravityCodeStep =
    input.remoteUrl && repoName
      ? `git clone ${input.remoteUrl} && cd ${repoName} && git fetch origin ${input.branch} && git checkout -b ${input.branch} FETCH_HEAD`
      : `git clone <origin URL of this repository> && cd <repository> && git fetch origin ${input.branch} && git checkout -b ${input.branch} FETCH_HEAD`;
  let step = 1;
  const lines = [
    `T3 Code moved this thread to ${label}.`,
    `${step++}. Code: ` +
      (input.providerDriver === "claude-cloud"
        ? `you are already on ${input.branch}`
        : input.providerDriver === "antigravity-cloud"
          ? antigravityCodeStep
          : `git fetch origin ${input.branch} && git checkout -b ${input.branch} FETCH_HEAD`),
  ];
  if (input.envDelivery != null) {
    lines.push(
      `${step++}. ${CloudEnvRelay.cloudEnvDecryptStep(input.envDelivery.ref, input.envDelivery.key)}`,
    );
  }
  lines.push(
    `${step++}. Context so far:\n${input.summary}`,
    `${step++}. Your task: ${input.task?.trim() ? input.task.trim() : "Continue where the thread left off."}`,
    `${step++}. When done: commit your changes and push them to ${input.branch} on origin, then reply with a short summary.`,
  );
  return lines.join("\n");
}

export interface CloudMoveResult {
  readonly threadId: ThreadId;
  readonly branch: string;
  readonly providerCloud: OrchestrationV2ProviderCloudState;
}

export interface CloudBringBackResult {
  readonly threadId: ThreadId;
  readonly worktreePath: string;
  readonly branch: string;
}

export interface CloudStatusResult {
  readonly threadId: ThreadId;
  /** Whether origin held a new commit past what this machine knew. */
  readonly advanced: boolean;
  readonly providerCloud: OrchestrationV2ProviderCloudState;
}

const IDENTITY_ENV: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: "T3 Code",
  GIT_AUTHOR_EMAIL: "t3code@users.noreply.github.com",
  GIT_COMMITTER_NAME: "T3 Code",
  GIT_COMMITTER_EMAIL: "t3code@users.noreply.github.com",
  GIT_TERMINAL_PROMPT: "0",
  GCM_INTERACTIVE: "never",
};

const ACTIVE_RUN_STATUSES = new Set(["running", "starting", "waiting", "queued", "preparing"]);

export class CloudHandoff extends Context.Service<
  CloudHandoff,
  {
    /** Pushes a snapshot of the thread's checkout to its cloud branch and starts the cloud turn. */
    readonly moveToCloud: (input: {
      readonly threadId: ThreadId;
      readonly providerDriver?: ProviderDriverKindType | undefined;
      readonly continuationPrompt?: string | undefined;
    }) => Effect.Effect<CloudMoveResult, ThreadHandoffError>;
    /** Fetches the cloud branch into a local worktree and switches the thread back to its local driver. */
    readonly bringBack: (input: {
      readonly threadId: ThreadId;
    }) => Effect.Effect<CloudBringBackResult, ThreadHandoffError>;
    /** Completes a provider-cloud turn for good, for turns (like Claude Q&A) that push no branch. */
    readonly markCloudTurnDone: (input: {
      readonly threadId: ThreadId;
    }) => Effect.Effect<CloudStatusResult, ThreadHandoffError>;
    /** Checks origin for new commits on the cloud branch and completes the turn if one landed. */
    readonly refreshCloudStatus: (input: {
      readonly threadId: ThreadId;
    }) => Effect.Effect<CloudStatusResult, ThreadHandoffError>;
    /** Best-effort delete of the thread's temporary cloud branch on origin (skipped when a PR is linked). */
    readonly cleanupCloudBranch: (threadId: ThreadId) => Effect.Effect<void>;
    /**
     * Commits the checkout's committed, uncommitted and untracked work (`.env*` strictly out)
     * as one commit and pushes it to `branch` on origin. Shared with cloud delegation, whose
     * child starts from the same snapshot a moved thread does.
     */
    readonly snapshotAndPush: (input: {
      readonly cwd: string;
      readonly branch: string;
    }) => Effect.Effect<
      { readonly commit: string; readonly remoteUrl: string | null },
      ThreadHandoffError
    >;
    /** Watches for settled/archived/deleted cloud threads and cleans their branches up. */
    readonly start_: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/peer/handoff/CloudHandoff") {}

const refused = (message: string, cause?: unknown) =>
  new ThreadHandoffError({
    reason: "refused",
    message,
    ...(cause === undefined ? {} : { cause }),
  });

const failed = (message: string, cause?: unknown) =>
  new ThreadHandoffError({
    reason: "failed",
    message,
    ...(cause === undefined ? {} : { cause }),
  });

const make = Effect.gen(function* () {
  const cloudScope = yield* Scope.Scope;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const gitWorkflow = yield* GitWorkflow.GitWorkflowService;
  const processes = yield* VcsProcess.VcsProcess;
  const envRelay = yield* CloudEnvRelay.CloudEnvRelay;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;

  const git = (
    cwd: string,
    args: ReadonlyArray<string>,
    options: { readonly env?: NodeJS.ProcessEnv; readonly allowNonZeroExit?: boolean } = {},
  ) =>
    processes
      .run({
        operation: "CloudHandoff",
        command: "git",
        cwd,
        args,
        timeoutMs: 120_000,
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(options.allowNonZeroExit === undefined
          ? {}
          : { allowNonZeroExit: options.allowNonZeroExit }),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ThreadHandoffError({
              reason: "failed",
              message: `git ${args[0] ?? "command"} failed while moving this thread to the cloud.`,
              cause,
            }),
        ),
        Effect.tapError((error) =>
          Effect.logWarning("cloud-handoff.git-step-failed", { step: args[0], cause: error.cause }),
        ),
      );

  const gitOut = (
    cwd: string,
    args: ReadonlyArray<string>,
    options?: { readonly env?: NodeJS.ProcessEnv },
  ) => git(cwd, args, options).pipe(Effect.map((result) => result.stdout.trim()));

  /** Committed, uncommitted and untracked work as one commit on `branch`, `.env*` strictly out. */
  const snapshotAndPush = Effect.fn("CloudHandoff.snapshotAndPush")(function* (
    cwd: string,
    branch: string,
  ) {
    const topLevel = yield* gitOut(cwd, ["rev-parse", "--show-toplevel"]).pipe(
      Effect.mapError((error) =>
        refused(
          "This thread's folder is not a Git repository, so it cannot move to the cloud.",
          error,
        ),
      ),
    );
    const head = yield* git(topLevel, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      allowNonZeroExit: true,
    }).pipe(
      Effect.flatMap((result) =>
        result.exitCode === 0 && result.stdout.trim().length > 0
          ? Effect.succeed(result.stdout.trim())
          : Effect.fail(
              refused(
                "This repository has no commit yet, so there is nothing to push to the cloud.",
              ),
            ),
      ),
    );
    const gitDir = yield* gitOut(topLevel, ["rev-parse", "--path-format=absolute", "--git-dir"]);
    const indexPath = path.join(
      gitDir,
      `t3-cloud-index-${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 12)}`,
    );
    const env = { ...IDENTITY_ENV, GIT_INDEX_FILE: indexPath };
    const commit = yield* Effect.gen(function* () {
      yield* git(topLevel, ["read-tree", head], { env });
      yield* git(topLevel, ["add", "--all", "--", ":/"], { env });
      // Env files never ride the snapshot branch; they travel encrypted through the relay instead.
      yield* git(
        topLevel,
        [
          "rm",
          "-r",
          "--cached",
          "--ignore-unmatch",
          "--force",
          "--",
          ".env",
          ".env.*",
          ":(glob)**/.env",
          ":(glob)**/.env.*",
        ],
        { env, allowNonZeroExit: true },
      );
      const tree = yield* gitOut(topLevel, ["write-tree"], { env });
      return yield* gitOut(
        topLevel,
        ["commit-tree", tree, "-p", head, "-m", "T3 Code: move thread to provider cloud"],
        { env },
      );
    }).pipe(
      Effect.ensuring(
        Effect.forEach([indexPath, `${indexPath}.lock`], (file) =>
          fileSystem.remove(file, { force: true }).pipe(Effect.ignore),
        ),
      ),
    );
    const remoteUrl = yield* git(topLevel, ["remote", "get-url", "origin"], {
      allowNonZeroExit: true,
    }).pipe(
      Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() || null : null)),
      Effect.orElseSucceed(() => null),
    );
    yield* git(topLevel, ["push", "origin", `${commit}:refs/heads/${branch}`], {
      env: IDENTITY_ENV,
    });
    return { commit, remoteUrl };
  });

  const deleteRemoteBranch = (cwd: string, branch: string) =>
    git(cwd, ["push", "origin", `:refs/heads/${branch}`], { env: IDENTITY_ENV }).pipe(
      Effect.asVoid,
      Effect.ignoreCause({ log: true }),
    );

  const knownCloudBranches = new Map<ThreadId, { readonly branch: string; readonly cwd: string }>();

  const cleanupCloudBranch: CloudHandoff["Service"]["cleanupCloudBranch"] = Effect.fn(
    "CloudHandoff.cleanupCloudBranch",
  )(function* (threadId) {
    const known = knownCloudBranches.get(threadId);
    const shell = yield* threads
      .getThreadShell(threadId)
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    const branch = shell?.providerCloud?.branch ?? known?.branch ?? null;
    if (branch === null) return;
    if (shell?.linkedPullRequest != null || shell?.branchPullRequest != null) return;
    const project =
      shell === null
        ? null
        : yield* projects.getById(shell.projectId).pipe(
            Effect.map(Option.getOrUndefined),
            Effect.orElseSucceed(() => undefined),
          );
    const cwd = project?.workspaceRoot ?? known?.cwd;
    if (cwd === undefined) return;
    knownCloudBranches.delete(threadId);
    yield* deleteRemoteBranch(cwd, branch);
  });

  const moveToCloud: CloudHandoff["Service"]["moveToCloud"] = Effect.fn("CloudHandoff.moveToCloud")(
    function* (input) {
      const threadId = input.threadId;
      const records = yield* threads
        .getThreadRecords(threadId, ["runs", "messages"], {
          messageRoles: ["user", "assistant"],
          recentMessageLimit: 2_000,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ThreadHandoffError({
                reason: "not_found",
                message: "The thread was not found.",
                cause,
              }),
          ),
        );
      const thread = records.thread;
      if (thread.archivedAt !== null || thread.deletedAt !== null) {
        return yield* refused("Unarchive the thread to move it to the cloud.");
      }
      if (thread.providerCloud !== undefined) {
        return yield* refused("This thread is already running on a provider cloud.");
      }
      if (records.runs.some((run) => ACTIVE_RUN_STATUSES.has(run.status))) {
        return yield* refused("The thread is running a turn. Stop it, then move it to the cloud.");
      }
      const project = yield* projects.getById(thread.projectId).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );
      if (project === undefined) {
        return yield* refused("This thread's project was not found.");
      }
      const cwd = thread.worktreePath ?? project.workspaceRoot;
      const available = yield* providers.getProviders;
      const currentDriver = available.find(
        (provider) => provider.instanceId === thread.modelSelection.instanceId,
      )?.driver;
      const cloudDriver =
        input.providerDriver ??
        (currentDriver === undefined ? undefined : cloudDriverForLocalDriver(currentDriver));
      if (cloudDriver === undefined) {
        return yield* refused("This thread's provider does not have a cloud counterpart yet.");
      }
      const cloudProvider = available.find(
        (provider) => provider.driver === cloudDriver && provider.enabled,
      );
      if (cloudProvider === undefined) {
        return yield* refused(
          `${cloudLabelForDriver(cloudDriver)} is not available here. Enable it and sign in, then move again.`,
        );
      }
      const branch = cloudBranchForThread(threadId);
      const { remoteUrl } = yield* snapshotAndPush(cwd, branch);

      const forwardEnv = yield* serverSettings.getSettings.pipe(
        Effect.map(
          (settings) =>
            resolveProjectSettings(settings, thread.projectId).settings
              .forwardEnvToProviderCloud !== false,
        ),
        Effect.orElseSucceed(() => true),
      );
      const delivery = yield* envRelay.deliver({ cwd, threadId, enabled: forwardEnv }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Cloud handoff could not deliver env files", {
            threadId,
            cause: String(cause),
          }).pipe(Effect.as(null)),
        ),
      );

      const providerCloud: OrchestrationV2ProviderCloudState = {
        providerDriver: cloudDriver,
        branch,
        remoteUrl,
        taskId: null,
        ...(delivery === null
          ? {}
          : { envFilesDelivered: [...delivery.files], envRef: delivery.ref }),
        status: "starting",
      };
      const cloudSelection: ModelSelection = {
        instanceId: cloudProvider.instanceId,
        model: thread.modelSelection.model,
        ...(thread.modelSelection.options === undefined
          ? {}
          : { options: thread.modelSelection.options }),
      };
      const unique = (yield* random.uuidV4()).replaceAll("-", "");
      yield* threads
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`command:cloud-move:${threadId}:${unique}:metadata`),
          threadId,
          branch: GitRefName.make(branch),
          providerCloud,
        })
        .pipe(
          Effect.mapError((error) =>
            failed("The thread could not be marked as a cloud thread.", error),
          ),
        );
      // A failed switch or opening turn must not leave the thread stamped as a cloud thread.
      const rollbackMove = Effect.gen(function* () {
        yield* threads
          .dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make(`command:cloud-move:${threadId}:${unique}:rollback-metadata`),
            threadId,
            branch: thread.branch,
            providerCloud: null,
          })
          .pipe(Effect.ignoreCause({ log: true }));
        yield* threads
          .dispatch({
            type: "thread.model-selection.set",
            commandId: CommandId.make(`command:cloud-move:${threadId}:${unique}:rollback-model`),
            threadId,
            modelSelection: thread.modelSelection,
          })
          .pipe(Effect.ignoreCause({ log: true }));
      });
      yield* threads
        .dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make(`command:cloud-move:${threadId}:${unique}:model`),
          threadId,
          modelSelection: cloudSelection,
        })
        .pipe(
          Effect.tapError(() => rollbackMove),
          Effect.mapError((error) =>
            failed("The thread could not switch to its cloud provider.", error),
          ),
        );
      const opening = formatCloudOpeningMessage({
        providerDriver: cloudDriver,
        branch,
        remoteUrl,
        envDelivery: delivery,
        summary: summarizeConversation(
          records.messages.flatMap((message) =>
            message.streaming ? [] : [{ role: message.role, text: message.text }],
          ),
        ),
        task: input.continuationPrompt,
      });
      yield* threads
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`command:cloud-move:${threadId}:${unique}:open`),
          threadId,
          messageId: MessageId.make(`message:cloud-move:${threadId}:${unique}`),
          text: opening,
          modelSelection: cloudSelection,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(
          Effect.tapError(() => rollbackMove),
          Effect.mapError((error) => failed("The cloud turn could not be started.", error)),
        );
      knownCloudBranches.set(threadId, { branch, cwd: project.workspaceRoot });
      return { threadId, branch, providerCloud };
    },
  );

  const bringBack: CloudHandoff["Service"]["bringBack"] = Effect.fn("CloudHandoff.bringBack")(
    function* (input) {
      const threadId = input.threadId;
      const records = yield* threads.getThreadRecords(threadId, []).pipe(
        Effect.mapError(
          (cause) =>
            new ThreadHandoffError({
              reason: "not_found",
              message: "The thread was not found.",
              cause,
            }),
        ),
      );
      const thread = records.thread;
      const providerCloud = thread.providerCloud;
      if (providerCloud === undefined) {
        return yield* refused("This thread is not running on a provider cloud.");
      }
      const branch = providerCloud.branch;
      if (branch === null || branch.length === 0) {
        return yield* refused("This cloud thread does not record a branch to bring back.");
      }
      const project = yield* projects.getById(thread.projectId).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );
      if (project === undefined) {
        return yield* refused("This thread's project was not found.");
      }
      let effectiveBranch = branch;
      yield* git(project.workspaceRoot, ["fetch", "origin", branch], { env: IDENTITY_ENV }).pipe(
        Effect.catchCause(() =>
          // Claude cloud may push its work to its own claude/* branch instead of ours.
          gitOut(project.workspaceRoot, ["ls-remote", "origin", "refs/heads/claude/*"], {
            env: IDENTITY_ENV,
          }).pipe(
            Effect.flatMap((listing) => {
              const pushed = [...parseLsRemoteRefs(listing).keys()]
                .map((ref) => ref.replace("refs/heads/", ""))
                .sort()
                .pop();
              return pushed === undefined
                ? Effect.fail(
                    failed(`The cloud branch ${branch} could not be fetched from origin.`),
                  )
                : git(project.workspaceRoot, ["fetch", "origin", pushed], {
                    env: IDENTITY_ENV,
                  }).pipe(Effect.tap(() => Effect.sync(() => (effectiveBranch = pushed))));
            }),
          ),
        ),
      );
      const commit = yield* gitOut(project.workspaceRoot, ["rev-parse", "FETCH_HEAD"]);
      const created = yield* gitWorkflow
        .createWorktree({
          cwd: project.workspaceRoot,
          refName: commit,
          newRefName: effectiveBranch,
          baseRefName: `refs/remotes/origin/${effectiveBranch}`,
          path: null,
        })
        .pipe(
          Effect.mapError((error) =>
            failed(
              `The cloud branch ${effectiveBranch} could not be fetched into a local worktree.`,
              error,
            ),
          ),
        );
      const worktreePath = created.worktree.path;
      const unique = (yield* random.uuidV4()).replaceAll("-", "");
      yield* threads
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`command:cloud-bring-back:${threadId}:${unique}:metadata`),
          threadId,
          branch: GitRefName.make(effectiveBranch),
          worktreePath: TrimmedNonEmptyString.make(worktreePath),
          providerCloud: null,
        })
        .pipe(
          Effect.mapError((error) =>
            failed("The thread could not be switched back to this machine.", error),
          ),
        );

      const localDriver = localDriverForProviderCloudDriver(providerCloud.providerDriver);
      if (localDriver !== undefined) {
        const available = yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []));
        const localProvider = available.find(
          (provider) => provider.driver === localDriver && provider.enabled,
        );
        if (localProvider !== undefined) {
          yield* threads
            .dispatch({
              type: "thread.model-selection.set",
              commandId: CommandId.make(`command:cloud-bring-back:${threadId}:${unique}:model`),
              threadId,
              modelSelection: {
                instanceId: localProvider.instanceId,
                model: thread.modelSelection.model,
                ...(thread.modelSelection.options === undefined
                  ? {}
                  : { options: thread.modelSelection.options }),
              },
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Cloud bring-back could not switch the model selection", {
                  threadId,
                  cause: String(cause),
                }),
              ),
            );
        }
      }

      // Claude teleport pulls the cloud transcript too; the worktree above is the deliverable,
      // so a machine where teleport is unusable still brings the branch back.
      if (providerCloud.providerDriver === "claude-cloud" && providerCloud.taskId !== null) {
        yield* processes
          .run({
            operation: "CloudHandoff",
            command: "claude",
            cwd: worktreePath,
            args: ["--teleport", providerCloud.taskId],
            timeoutMs: 120_000,
          })
          .pipe(
            Effect.ignoreCause({ log: true }),
            Effect.tapError((cause) =>
              Effect.logWarning("Cloud bring-back teleport was not usable", {
                threadId,
                cause: String(cause),
              }),
            ),
            Effect.ignoreCause({ log: true }),
          );
      }
      knownCloudBranches.delete(threadId);
      if (thread.linkedPullRequest == null && thread.branchPullRequest == null) {
        yield* deleteRemoteBranch(project.workspaceRoot, effectiveBranch);
      }
      return { threadId, worktreePath, branch: effectiveBranch };
    },
  );

  const completeCloudThread = Effect.fn("CloudHandoff.completeCloudThread")(function* (
    threadId: ThreadId,
    providerCloud: OrchestrationV2ProviderCloudState,
    advanced: boolean,
  ) {
    const completed: OrchestrationV2ProviderCloudState = { ...providerCloud, status: "completed" };
    if (providerCloud.status === "starting" || providerCloud.status === "running") {
      if (providerCloud.providerDriver === "claude-cloud") {
        signalClaudeCloudTurnComplete(threadId);
      } else if (providerCloud.providerDriver === "antigravity-cloud") {
        signalAntigravityCloudTurnComplete(threadId);
      }
    }
    const unique = (yield* random.uuidV4()).replaceAll("-", "");
    yield* threads
      .dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(`command:cloud-done:${threadId}:${unique}`),
        threadId,
        providerCloud: completed,
      })
      .pipe(
        Effect.mapError((error) => failed("The cloud thread could not be marked done.", error)),
      );
    return { threadId, advanced, providerCloud: completed };
  });

  const loadCloudShell = Effect.fn("CloudHandoff.loadCloudShell")(function* (threadId: ThreadId) {
    const shell = yield* threads.getThreadShell(threadId).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadHandoffError({
            reason: "not_found",
            message: "The thread was not found.",
            cause,
          }),
      ),
    );
    if (shell === null) {
      return yield* new ThreadHandoffError({
        reason: "not_found",
        message: "The thread was not found.",
      });
    }
    if (shell.providerCloud === undefined) {
      return yield* refused("This thread is not running on a provider cloud.");
    }
    return shell;
  });

  const markCloudTurnDone: CloudHandoff["Service"]["markCloudTurnDone"] = Effect.fn(
    "CloudHandoff.markCloudTurnDone",
  )(function* (input) {
    const shell = yield* loadCloudShell(input.threadId);
    const providerCloud = shell.providerCloud;
    if (providerCloud === undefined) {
      return yield* refused("This thread is not running on a provider cloud.");
    }
    return yield* completeCloudThread(input.threadId, providerCloud, false);
  });

  const refreshCloudStatus: CloudHandoff["Service"]["refreshCloudStatus"] = Effect.fn(
    "CloudHandoff.refreshCloudStatus",
  )(function* (input) {
    const shell = yield* loadCloudShell(input.threadId);
    const providerCloud = shell.providerCloud;
    if (providerCloud === undefined) {
      return yield* refused("This thread is not running on a provider cloud.");
    }
    const branch = providerCloud.branch;
    if (branch === null || branch.length === 0 || providerCloud.status === "completed") {
      return { threadId: input.threadId, advanced: false, providerCloud };
    }
    const project = yield* projects.getById(shell.projectId).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    );
    if (project === undefined) {
      return yield* refused("This thread's project was not found.");
    }
    const listing = yield* gitOut(
      project.workspaceRoot,
      ["ls-remote", "origin", `refs/heads/${branch}`, "refs/heads/claude/*"],
      { env: IDENTITY_ENV },
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Cloud refresh could not list origin", {
          threadId: input.threadId,
          cause: String(cause),
        }).pipe(Effect.as("")),
      ),
    );
    const next = parseLsRemoteRefs(listing);
    const tracked = yield* gitOut(project.workspaceRoot, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/remotes/origin/${branch}`,
    ]).pipe(Effect.orElseSucceed(() => ""));
    const baseline = new Map<string, string>();
    if (tracked.length > 0) baseline.set(`refs/heads/${branch}`, tracked);
    const advanced = cloudBranchAdvanced({ baseline, next, branch });
    if (!advanced) {
      return { threadId: input.threadId, advanced: false, providerCloud };
    }
    return yield* completeCloudThread(input.threadId, providerCloud, true);
  });

  const observeThread = Effect.fn("CloudHandoff.observeThread")(
    function* (threadId: ThreadId) {
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.catchCause(() => Effect.succeed(null)));
      if (shell?.providerCloud?.branch != null) {
        const project = yield* projects.getById(shell.projectId).pipe(
          Effect.map(Option.getOrUndefined),
          Effect.orElseSucceed(() => undefined),
        );
        if (project !== undefined) {
          knownCloudBranches.set(threadId, {
            branch: shell.providerCloud.branch,
            cwd: project.workspaceRoot,
          });
        }
      }
      const settled = shell === null || shell.archivedAt !== null || shell.deletedAt !== null;
      if (settled) {
        yield* cleanupCloudBranch(threadId).pipe(Effect.ignoreCause({ log: true }));
      }
    },
    Effect.ignoreCause({ log: true }),
  );

  const start_: CloudHandoff["Service"]["start_"] = () =>
    forkParked(
      threads.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type.startsWith("thread.") ||
            event.type.includes("archiv") ||
            event.type.includes("delet"),
        ),
        Stream.runForEach((event) => observeThread(event.threadId).pipe(Effect.forkIn(cloudScope))),
        Effect.ignoreCause({ log: true }),
      ),
    );

  return CloudHandoff.of({
    moveToCloud,
    bringBack,
    markCloudTurnDone,
    refreshCloudStatus,
    cleanupCloudBranch,
    snapshotAndPush: Effect.fn("CloudHandoff.snapshotAndPush")(
      (input: { readonly cwd: string; readonly branch: string }) =>
        snapshotAndPush(input.cwd, input.branch),
    ),
    start_,
  });
});

export const layer: Layer.Layer<
  CloudHandoff,
  never,
  | ThreadManagement.ThreadManagementService
  | ProjectService.ProjectService
  | ProviderRegistry.ProviderRegistry
  | ServerSettings.ServerSettingsService
  | GitWorkflow.GitWorkflowService
  | VcsProcess.VcsProcess
  | CloudEnvRelay.CloudEnvRelay
  | FileSystem.FileSystem
  | Path.Path
  | SecureRandom.SecureRandom
> = Layer.effect(CloudHandoff, make);
