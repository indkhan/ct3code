import {
  CommandId,
  GitRefName,
  MessageId,
  TrimmedNonEmptyString,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MODEL_BY_PROVIDER } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderCloudState,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ThreadHandoffError } from "@t3tools/contracts/peerLink";
import {
  ProviderDriverKind,
  type ProviderDriverKind as ProviderDriverKindType,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as GitWorkflow from "../../git/GitWorkflowService.ts";
import {
  cloudBranchAdvanced,
  parseLsRemoteRefs,
  signalAntigravityCloudTurnComplete,
  signalClaudeCloudTurnComplete,
  signalCodexCloudTurnComplete,
} from "../../orchestration-v2/Adapters/cloudShared.ts";
import { OpensCloudMove } from "../../orchestration-v2/CloudTurnPreparation.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import { forkParked } from "../../serverActivation.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as CloudEnvRelay from "./CloudEnvRelay.ts";

/** The local driver each provider-cloud driver continues, for every vendor cloud. */
const LOCAL_TO_PROVIDER_CLOUD_DRIVERS: Readonly<Record<string, ProviderDriverKindType>> = {
  codex: ProviderDriverKind.make("codex-cloud"),
  claudeAgent: ProviderDriverKind.make("claude-cloud"),
  antigravity: ProviderDriverKind.make("antigravity-cloud"),
};

const PROVIDER_CLOUD_TO_LOCAL_DRIVERS: Readonly<Record<string, ProviderDriverKindType>> = {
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

/** `base`, or the first `base-N` origin does not hold yet. */
export function nextCloudBranch(base: string, taken: ReadonlyMap<string, string>): string {
  let branch = base;
  for (let n = 2; taken.has(`refs/heads/${branch}`); n++) branch = `${base}-${n}`;
  return branch;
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
  readonly nothingPushed?: boolean;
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

const STOP_TIMEOUT_MS = 60_000;

/** `selection` for another provider: the same model when it offers it, else its default. */
export function selectionForProvider(
  selection: ModelSelection,
  provider: Pick<ServerProvider, "instanceId" | "driver" | "models">,
): ModelSelection {
  const available = provider.models;
  const same = available.length === 0 || available.some((model) => model.slug === selection.model);
  if (same) return { ...selection, instanceId: provider.instanceId };
  const fallback = DEFAULT_MODEL_BY_PROVIDER[provider.driver];
  return {
    instanceId: provider.instanceId,
    model:
      available.find((model) => model.isDefault === true)?.slug ??
      available.find((model) => model.slug === fallback)?.slug ??
      available[0]?.slug ??
      selection.model,
  };
}

const ACTIVE_RUN_STATUSES = new Set(["running", "starting", "waiting", "queued", "preparing"]);

export class CloudHandoff extends Context.Service<
  CloudHandoff,
  {
    /**
     * Stops the running turn, pushes a snapshot of the thread's checkout to its cloud branch and
     * starts the cloud turn. A thread already in a cloud continues in `providerDriver`'s instead.
     */
    readonly moveToCloud: (input: {
      readonly threadId: ThreadId;
      readonly providerDriver?: ProviderDriverKindType | undefined;
      readonly continuationPrompt?: string | undefined;
      readonly stopSubagents?: boolean | undefined;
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
     * Commits the checkout's committed, uncommitted and untracked work (env file edits left out)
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

  /** Committed, uncommitted and untracked work as one commit on `branch`, without env file edits. */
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
      // Env files never ride the snapshot branch; they travel encrypted through the relay instead.
      // One the repository already tracks stays as committed, so the branch does not delete it.
      yield* git(
        topLevel,
        [
          "add",
          "--all",
          "--",
          ":/",
          ":(exclude,top).t3-cloud-worktrees",
          ":(exclude,glob)**/.env",
          ":(exclude,glob)**/.env.*",
        ],
        { env },
      );
      // Templates hold no secrets, and the relay does not carry them.
      yield* Effect.forEach(
        [".example", ".sample", ".template"],
        (suffix) =>
          git(topLevel, ["add", "--all", "--", `:(glob)**/.env*${suffix}`], {
            env,
            allowNonZeroExit: true,
          }),
        { discard: true },
      );
      const tree = yield* gitOut(topLevel, ["write-tree"], { env });
      return yield* gitOut(
        topLevel,
        ["commit-tree", tree, "-p", head, "-m", "CT3 Code: move thread to provider cloud"],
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
    yield* git(
      topLevel,
      [
        "push",
        `--force-with-lease=refs/heads/${branch}:`,
        "origin",
        `${commit}:refs/heads/${branch}`,
      ],
      {
        env: IDENTITY_ENV,
      },
    );
    return { commit, remoteUrl };
  });

  const deleteRemoteBranch = (cwd: string, branch: string, sha: string | undefined) =>
    !sha || !/^t3code\/cloud\/[a-z0-9]+(?:-\d+)?$/u.test(branch)
      ? Effect.void
      : git(
          cwd,
          [
            "push",
            `--force-with-lease=refs/heads/${branch}:${sha}`,
            "origin",
            `:refs/heads/${branch}`,
          ],
          { env: IDENTITY_ENV },
        ).pipe(Effect.asVoid, Effect.ignoreCause({ log: true }));

  const knownCloudBranches = new Map<ThreadId, { readonly branch: string; readonly cwd: string }>();

  const cleanupCloudBranchWithShell = Effect.fn("CloudHandoff.cleanupCloudBranch")(function* (
    threadId: ThreadId,
    preloadedShell?: Pick<
      OrchestrationV2AppThread,
      "projectId" | "providerCloud" | "linkedPullRequest" | "branchPullRequest"
    > | null,
  ) {
    const known = knownCloudBranches.get(threadId);
    const shell =
      preloadedShell !== undefined
        ? preloadedShell
        : yield* threads
            .getThreadShell(threadId)
            .pipe(Effect.catchCause(() => Effect.succeed(null)));
    const branch = shell?.providerCloud?.branch ?? known?.branch ?? null;
    if (branch === null) {
      knownCloudBranches.delete(threadId);
      return;
    }
    if (shell?.linkedPullRequest != null || shell?.branchPullRequest != null) {
      knownCloudBranches.delete(threadId);
      return;
    }
    const project =
      shell === null
        ? null
        : yield* projects.getById(shell.projectId).pipe(
            Effect.map(Option.getOrUndefined),
            Effect.orElseSucceed(() => undefined),
          );
    const cwd = project?.workspaceRoot ?? known?.cwd;
    knownCloudBranches.delete(threadId);
    if (cwd === undefined) return;
    yield* deleteRemoteBranch(cwd, branch, shell?.providerCloud?.snapshotSha);
  });

  const cleanupCloudBranch: CloudHandoff["Service"]["cleanupCloudBranch"] = (threadId) =>
    cleanupCloudBranchWithShell(threadId);

  const checkOrigin = Effect.fn("CloudHandoff.checkOrigin")(function* (cwd: string) {
    const remote = yield* git(cwd, ["remote", "get-url", "origin"], { allowNonZeroExit: true });
    const url = remote.exitCode === 0 ? remote.stdout.trim() : "";
    if (url === "") {
      return yield* refused(
        "This repository has no remote named origin, and cloud agents get the code from there. Publish it to GitHub first.",
      );
    }
    // A dry run asks origin for write access without changing anything there.
    yield* git(
      cwd,
      ["push", "--dry-run", "--no-verify", "origin", "HEAD:refs/heads/t3code/cloud/access-check"],
      { env: IDENTITY_ENV },
    ).pipe(
      Effect.mapError((error) =>
        refused(
          "This computer cannot push to the repository's origin, which the cloud needs. Check your Git sign-in and that you have write access.",
          error,
        ),
      ),
    );
  });

  /** Ends the thread's work so its checkout stands still. True when a running turn was cut short. */
  const stopForMove = Effect.fn("CloudHandoff.stopForMove")(function* (input: {
    readonly threadId: ThreadId;
    readonly stopSubagents: boolean;
  }) {
    const { threadId } = input;
    const stopFailed = (cause: unknown) =>
      failed("The running turn could not be stopped, so the thread stays on this machine.", cause);
    const { runs, subagents } = yield* threads
      .getThreadRecords(threadId, ["runs", "subagents"])
      .pipe(Effect.mapError(stopFailed));
    const running = subagents.filter((task) => isOrchestrationV2WorkActive(task.status)).length;
    if (running > 0 && !input.stopSubagents) {
      return yield* new ThreadHandoffError({
        reason: "refused",
        runningSubagents: running,
        message:
          running === 1
            ? "A subagent is still working. Wait for it, or stop it and move now."
            : `${running} subagents are still working. Wait for them, or stop them and move now.`,
      });
    }
    // Stopping the turn would start the next queued message here, on the checkout being packed.
    if (runs.some((run) => run.status === "queued")) {
      return yield* refused(
        "This thread has queued messages. Let them run or remove them, then continue in the cloud.",
      );
    }
    const unique = (yield* random.uuidV4()).replaceAll("-", "");
    const active = runs.find((run) => ACTIVE_RUN_STATUSES.has(run.status));
    if (active === undefined && running === 0) return false;
    yield* threads
      .dispatch({
        type: "thread.stop",
        commandId: CommandId.make(`command:cloud-move:${threadId}:${unique}:stop`),
        threadId,
        reason: "Continuing in the cloud",
      })
      .pipe(Effect.mapError(stopFailed));
    const deadline = (yield* Clock.currentTimeMillis) + STOP_TIMEOUT_MS;
    while (true) {
      const now = yield* threads
        .getThreadRecords(threadId, ["runs", "subagents"])
        .pipe(Effect.mapError(stopFailed));
      const busy =
        now.runs.some((run) => ACTIVE_RUN_STATUSES.has(run.status)) ||
        now.subagents.some((task) => isOrchestrationV2WorkActive(task.status));
      if (!busy) return active !== undefined;
      if ((yield* Clock.currentTimeMillis) >= deadline) {
        return yield* failed(
          "The running work did not stop in time, so the thread stays on this machine. Stop it, then try again.",
        );
      }
      yield* Effect.sleep("250 millis");
    }
  });

  /** Another vendor's cloud takes the thread over from its branch; the turn start opens its session. */
  const continueInOtherCloud = Effect.fn("CloudHandoff.continueInOtherCloud")(function* (
    thread: OrchestrationV2AppThread,
    runs: ReadonlyArray<OrchestrationV2Run>,
    input: Parameters<CloudHandoff["Service"]["moveToCloud"]>[0],
  ) {
    const cloud = thread.providerCloud;
    if (
      cloud === undefined ||
      input.providerDriver === undefined ||
      input.providerDriver === cloud.providerDriver
    ) {
      return yield* refused("This thread is already running on a provider cloud.");
    }
    if (cloud.branch === null) {
      return yield* refused("This cloud thread does not record a branch to continue from.");
    }
    if (runs.some((run) => ACTIVE_RUN_STATUSES.has(run.status))) {
      return yield* refused(
        "Wait for this cloud turn to push its work, or stop it, before another cloud continues it.",
      );
    }
    const label = cloudLabelForDriver(input.providerDriver);
    const target = (yield* providers.getProviders).find(
      (provider) => provider.driver === input.providerDriver && provider.enabled,
    );
    if (target === undefined) {
      return yield* refused(
        `${label} is not available here. Enable it and sign in, then try again.`,
      );
    }
    const unique = (yield* random.uuidV4()).replaceAll("-", "");
    const modelSelection = selectionForProvider(thread.modelSelection, target);
    yield* threads
      .dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make(`command:cloud-switch:${thread.id}:${unique}:model`),
        threadId: thread.id,
        modelSelection,
      })
      .pipe(Effect.mapError((error) => failed(`The thread could not switch to ${label}.`, error)));
    yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`command:cloud-switch:${thread.id}:${unique}:open`),
        threadId: thread.id,
        messageId: MessageId.make(`message:cloud-switch:${thread.id}:${unique}`),
        text: input.continuationPrompt?.trim() || "Continue where this thread left off.",
        modelSelection,
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.provideService(OpensCloudMove, true),
        Effect.mapError((error) => failed("The cloud turn could not be started.", error)),
      );
    return { threadId: thread.id, branch: cloud.branch, providerCloud: cloud };
  });

  const moveToCloud: CloudHandoff["Service"]["moveToCloud"] = Effect.fn("CloudHandoff.moveToCloud")(
    function* (input) {
      const threadId = input.threadId;
      const records = yield* threads.getThreadRecords(threadId, ["runs"]).pipe(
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
        return yield* continueInOtherCloud(thread, records.runs, input);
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
      // Everything that can refuse the move is checked before anything of the user's is stopped.
      yield* checkOrigin(cwd);
      const stopped = yield* stopForMove({
        threadId,
        stopSubagents: input.stopSubagents === true,
      });
      const base = cloudBranchForThread(threadId);
      // An earlier move may have left its branch on origin, and a push to it would be refused.
      const taken = yield* gitOut(cwd, ["ls-remote", "origin", `refs/heads/${base}*`], {
        env: IDENTITY_ENV,
      }).pipe(
        Effect.map((listing) => parseLsRemoteRefs(listing)),
        Effect.orElseSucceed(() => new Map<string, string>()),
      );
      const branch = nextCloudBranch(base, taken);
      const { remoteUrl, commit } = yield* snapshotAndPush(cwd, branch);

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
        snapshotSha: commit,
        taskId: null,
        ...(delivery === null
          ? {}
          : { envFilesDelivered: [...delivery.files], envRef: delivery.ref }),
        status: "starting",
      };
      const cloudSelection = selectionForProvider(thread.modelSelection, cloudProvider);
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
          Effect.tapError(() => deleteRemoteBranch(cwd, branch, commit)),
          Effect.mapError((error) =>
            failed("The thread could not be marked as a cloud thread.", error),
          ),
        );
      // A failed switch or opening turn must not leave the thread stamped as a cloud thread.
      const rollbackMove = Effect.gen(function* () {
        yield* deleteRemoteBranch(cwd, branch, commit);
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
      yield* threads
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`command:cloud-move:${threadId}:${unique}:open`),
          threadId,
          messageId: MessageId.make(`message:cloud-move:${threadId}:${unique}`),
          text:
            input.continuationPrompt?.trim() ||
            (stopped
              ? "I moved this thread to the cloud while you were working. Continue the unfinished work from where it stopped."
              : "Continue where this thread left off."),
          modelSelection: cloudSelection,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(
          Effect.provideService(OpensCloudMove, true),
          Effect.tapError(() => rollbackMove),
          Effect.mapError((error) => failed("The cloud turn could not be started.", error)),
        );
      knownCloudBranches.set(threadId, { branch, cwd: project.workspaceRoot });
      // An earlier attempt's failure notice would otherwise stay on the moved thread.
      if (thread.handoff?.state === "failed") {
        yield* threads
          .dispatch({
            type: "thread.handoff.update",
            commandId: CommandId.make(`command:cloud-move:${threadId}:${unique}:clear-failed`),
            threadId,
            expected: "failed",
            handoff: null,
          })
          .pipe(Effect.ignoreCause({ log: true }));
      }
      return { threadId, branch, providerCloud };
    },
  );

  const bringBack: CloudHandoff["Service"]["bringBack"] = Effect.fn("CloudHandoff.bringBack")(
    function* (input) {
      const threadId = input.threadId;
      const records = yield* threads.getThreadRecords(threadId, ["runs"]).pipe(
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
      if (
        records.runs.some((run) => ACTIVE_RUN_STATUSES.has(run.status)) ||
        providerCloud.status === "running" ||
        providerCloud.status === "starting"
      ) {
        return yield* refused(
          "Wait for this cloud turn to finish or stop it before bringing it back.",
        );
      }
      const effectiveBranch = branch;
      const ref = `refs/heads/${branch}`;
      const remote = yield* gitOut(project.workspaceRoot, ["ls-remote", "--refs", "origin", ref], {
        env: IDENTITY_ENV,
      });
      const commit = parseLsRemoteRefs(remote).get(ref);
      if (!commit)
        return yield* refused(
          `Cloud branch ${branch} is missing on origin. No other branch was substituted.`,
        );
      const snapshot = providerCloud.snapshotSha;
      // An answer needs no commit, and a cloud without push access never has one. The thread still
      // comes back, on the last pushed code.
      const nothingPushed =
        commit === snapshot ||
        (commit === providerCloud.turnBaseSha && providerCloud.resultSha !== commit);
      yield* git(project.workspaceRoot, ["fetch", "--no-write-fetch-head", "origin", ref], {
        env: IDENTITY_ENV,
      });
      if (snapshot) {
        const ancestry = yield* git(
          project.workspaceRoot,
          ["merge-base", "--is-ancestor", snapshot, commit],
          { allowNonZeroExit: true },
        );
        if (ancestry.exitCode !== 0)
          return yield* refused("The cloud branch no longer descends from this thread's snapshot.");
      }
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
              modelSelection: selectionForProvider(thread.modelSelection, localProvider),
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

      // Teleport is interactive and can switch branches. Never let it replace the verified checkout.
      knownCloudBranches.delete(threadId);
      if (thread.linkedPullRequest == null && thread.branchPullRequest == null) {
        yield* deleteRemoteBranch(
          project.workspaceRoot,
          effectiveBranch,
          providerCloud.snapshotSha ? commit : undefined,
        );
      }
      return {
        threadId,
        worktreePath,
        branch: effectiveBranch,
        ...(nothingPushed ? { nothingPushed } : {}),
      };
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
      } else if (providerCloud.providerDriver === "codex-cloud") {
        signalCodexCloudTurnComplete(threadId);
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
      ["ls-remote", "origin", `refs/heads/${branch}`],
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
    const tracked =
      providerCloud.turnBaseSha ??
      providerCloud.snapshotSha ??
      (yield* gitOut(project.workspaceRoot, [
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/remotes/origin/${branch}`,
      ]).pipe(Effect.orElseSucceed(() => "")));
    const baseline = new Map<string, string>();
    if (tracked.length > 0) baseline.set(`refs/heads/${branch}`, tracked);
    const advanced = cloudBranchAdvanced({ baseline, next, branch });
    if (!advanced) {
      return { threadId: input.threadId, advanced: false, providerCloud };
    }
    return yield* completeCloudThread(input.threadId, providerCloud, true);
  });

  const observeThread = Effect.fn("CloudHandoff.observeThread")(
    function* (threadId: ThreadId, eventPayload?: unknown) {
      const payloadThread =
        eventPayload !== null &&
        typeof eventPayload === "object" &&
        "providerCloud" in eventPayload &&
        "projectId" in eventPayload
          ? (eventPayload as OrchestrationV2AppThread)
          : undefined;
      const known = knownCloudBranches.get(threadId);
      // Fast-path: ignore non-cloud threads without touching SQLite.
      if (payloadThread !== undefined && payloadThread.providerCloud?.branch == null && !known) {
        return;
      }
      const shell =
        payloadThread !== undefined
          ? payloadThread
          : yield* threads
              .getThreadShell(threadId)
              .pipe(Effect.catchCause(() => Effect.succeed(null)));
      if (shell?.providerCloud?.branch != null) {
        if (known?.branch !== shell.providerCloud.branch) {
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
      }
      const settled = shell === null || shell.archivedAt !== null || shell.deletedAt !== null;
      if (settled && (shell?.providerCloud?.branch != null || knownCloudBranches.has(threadId))) {
        yield* cleanupCloudBranchWithShell(threadId, shell).pipe(Effect.ignoreCause({ log: true }));
      }
    },
    Effect.ignoreCause({ log: true }),
  );

  const CLOUD_OBSERVED_THREAD_EVENTS = new Set([
    "thread.created",
    "thread.metadata-updated",
    "thread.archived",
    "thread.deleted",
    "thread.settled",
  ]);

  const start_: CloudHandoff["Service"]["start_"] = () =>
    forkParked(
      threads.streamDomainEvents.pipe(
        Stream.filter((event) => CLOUD_OBSERVED_THREAD_EVENTS.has(event.type)),
        Stream.mapEffect((event) => observeThread(event.threadId, event.payload), {
          concurrency: 2,
        }),
        Stream.runDrain,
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
