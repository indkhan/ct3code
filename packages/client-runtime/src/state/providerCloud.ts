import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ProviderCloudState } from "@t3tools/contracts/orchestrationV2";
import type { ThreadHandoffError } from "@t3tools/contracts/peerLink";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type M, msg } from "gt-i18n";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { type createThreadHandoffEnvironmentAtoms, threadCanStartHandoff } from "./peerLinks.ts";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "./runtime.ts";

/** Vendor clouds offered by the Cloud workspace mode, in picker order. */
const CLOUD_PROVIDER_DRIVER_KINDS = ["codex-cloud", "claude-cloud", "antigravity-cloud"] as const;

export type CloudProviderDriverKind = (typeof CLOUD_PROVIDER_DRIVER_KINDS)[number];

export function isCloudProviderDriverKind(
  driverKind: string | null | undefined,
): driverKind is CloudProviderDriverKind {
  return (
    driverKind === "codex-cloud" ||
    driverKind === "claude-cloud" ||
    driverKind === "antigravity-cloud"
  );
}

/** Hidden child drivers that run on a vendor cloud rather than this machine. */
export function isProviderCloudProvider(
  provider: Pick<ServerProvider, "executionLocation" | "parentDriver">,
): boolean {
  return provider.executionLocation === "provider-cloud" || provider.parentDriver !== undefined;
}

/** Enabled vendor clouds the server offers, first-seen order, one per driver. */
function enabledCloudProviderDrivers(
  providers: ReadonlyArray<Pick<ServerProvider, "driver" | "enabled" | "executionLocation">>,
): ReadonlyArray<ServerProvider["driver"]> {
  const drivers: Array<ServerProvider["driver"]> = [];
  for (const provider of providers) {
    if (
      provider.enabled &&
      provider.executionLocation === "provider-cloud" &&
      !drivers.includes(provider.driver)
    ) {
      drivers.push(provider.driver);
    }
  }
  return drivers;
}

/** The cloud driver a Cloud draft uses without an explicit pick: the first enabled one, never assumed. */
export function defaultCloudProviderDriver(
  providers: ReadonlyArray<Pick<ServerProvider, "driver" | "enabled" | "executionLocation">>,
): ServerProvider["driver"] | undefined {
  return enabledCloudProviderDrivers(providers)[0];
}

/** The cloud driver each local driver can move a thread to. */
const LOCAL_TO_CLOUD_DRIVER_KINDS: Readonly<Record<string, string>> = {
  codex: "codex-cloud",
  claudeAgent: "claude-cloud",
  antigravity: "antigravity-cloud",
};

export function cloudDriverForLocalDriverKind(
  driverKind: string | null | undefined,
): CloudProviderDriverKind | undefined {
  if (driverKind == null) return undefined;
  const cloud = LOCAL_TO_CLOUD_DRIVER_KINDS[driverKind];
  return isCloudProviderDriverKind(cloud) ? cloud : undefined;
}

/** Claude and Antigravity remote turns can finish without pushing code, so they offer manual completion. */
export function providerCloudShowsMarkDone(driverKind: string | null | undefined): boolean {
  return driverKind === "claude-cloud" || driverKind === "antigravity-cloud";
}

export function providerCloudVendorLabel(driverKind: string | null | undefined): string {
  switch (driverKind) {
    case "codex-cloud":
      return "Codex";
    case "claude-cloud":
      return "Claude Code";
    case "antigravity-cloud":
      return "Antigravity";
    default:
      return "provider";
  }
}

export interface ProviderCloudGitHubSetup {
  readonly title: string;
  readonly description: string;
  readonly actionLabel: string;
  readonly url: string;
  readonly command?: string;
}

/**
 * How a user gives a cloud-capable provider write access to GitHub repositories, shown next to
 * the provider's account settings on every client.
 */
export function providerCloudGitHubSetup(
  driverKind: string | null | undefined,
  resolve: M,
): ProviderCloudGitHubSetup | null {
  switch (driverKind) {
    case "claudeAgent":
    case "claude-cloud":
      return {
        title: resolve(msg("Cloud GitHub access")),
        description: resolve(
          msg(
            "Install the Claude GitHub app on your repositories so Claude Code cloud can push branches.",
          ),
        ),
        actionLabel: resolve(msg("Connect GitHub")),
        url: "https://github.com/apps/claude/installations/select_target",
      };
    case "codex":
    case "codex-cloud":
      return {
        title: resolve(msg("Cloud GitHub access")),
        description: resolve(
          msg(
            "Connect your GitHub repositories in ChatGPT Codex environments so Codex cloud can clone and push branches.",
          ),
        ),
        actionLabel: resolve(msg("Connect GitHub")),
        url: "https://chatgpt.com/codex/settings/environments",
      };
    case "antigravity":
    case "antigravity-cloud":
      return {
        title: resolve(msg("Cloud GitHub access")),
        description: resolve(
          msg(
            "Run agy --remote-agent, then /plugin to sign in to GitHub so Antigravity remote can clone private repos and push branches.",
          ),
        ),
        actionLabel: resolve(msg("Remote agents guide")),
        url: "https://antigravity.google/docs/remote-agents",
        command: "agy --remote-agent",
      };
    default:
      return null;
  }
}

/** The host's new-pull-request page for a branch, from any common git remote URL shape. */
export function pullRequestUrlForBranch(
  remoteUrl: string | null | undefined,
  branch: string | null | undefined,
): string | null {
  if (!remoteUrl || !branch) return null;
  const trimmed = remoteUrl.trim().replace(/\.git\/?$/, "");
  const scpLike = /^[^@/]+@([^:/]+):(.+)$/.exec(trimmed);
  const webBase = scpLike
    ? `https://${scpLike[1]}/${scpLike[2]}`
    : trimmed.replace(/^ssh:\/\/(?:[^@/]+@)?/, "https://");
  if (!/^https?:\/\//.test(webBase)) return null;
  return `${webBase.replace(/\/$/, "")}/pull/new/${branch}`;
}

type CloudThread = Pick<
  EnvironmentThreadShell,
  "providerCloud" | "modelSelection" | "handoff" | "archivedAt" | "latestUserMessageAt"
>;

/** The cloud a local thread can continue in: its own vendor's, when its environment offers that. */
export function cloudMoveDriverForThread(
  thread: CloudThread,
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver" | "enabled">>,
): CloudProviderDriverKind | undefined {
  if (
    thread.providerCloud !== undefined ||
    thread.archivedAt !== null ||
    // Nothing to continue yet; a new thread starts in the cloud from its workspace picker.
    thread.latestUserMessageAt === null ||
    !threadCanStartHandoff(thread.handoff)
  ) {
    return undefined;
  }
  const driver = cloudDriverForLocalDriverKind(
    providers.find((provider) => provider.instanceId === thread.modelSelection.instanceId)?.driver,
  );
  return driver !== undefined &&
    providers.some((provider) => provider.driver === driver && provider.enabled)
    ? driver
    : undefined;
}

const cloudTurnIsActive = (
  cloud: Pick<OrchestrationV2ProviderCloudState, "status"> | undefined,
): boolean => cloud?.status === "starting" || cloud?.status === "running";

/** Whether Bring back has a branch to fetch and no cloud turn still writes to it. */
export const cloudThreadCanComeBack = (
  thread: Pick<EnvironmentThreadShell, "providerCloud">,
): boolean => thread.providerCloud?.branch != null && !cloudTurnIsActive(thread.providerCloud);

/**
 * What to know before another vendor's cloud takes a thread over, or null. It starts from the
 * branch, so edits the last session left unpushed stay behind in that session.
 */
export const cloudSwitchWarning = (
  cloud: OrchestrationV2ProviderCloudState | undefined,
  nextDriver: string | null | undefined,
  resolve: M,
): { readonly title: string; readonly description: string } | null => {
  if (
    cloud === undefined ||
    cloudTurnIsActive(cloud) ||
    !isCloudProviderDriverKind(nextDriver) ||
    nextDriver === cloud.providerDriver ||
    (cloud.resultSha !== undefined && cloud.resultSha !== cloud.turnBaseSha)
  ) {
    return null;
  }
  const previous = providerCloudVendorLabel(cloud.providerDriver);
  const next = providerCloudVendorLabel(nextDriver);
  return {
    title: resolve(msg`${{ previous }} pushed nothing in its last turn`),
    description: resolve(
      msg`${{ next }} starts from the pushed branch and gets the whole conversation. If ${{ previous }} changed files in that turn, ask it to push them first.`,
    ),
  };
};

export type RunningSubagentsChoice = "wait" | "stop";

/** The question a move asks when subagents still work, so every client words it the same. */
export const runningSubagentsCopy = (count: number, resolve: M) => ({
  title:
    count === 1
      ? resolve(msg("A subagent is still working"))
      : resolve(msg`${{ count }} subagents are still working`),
  description: resolve(
    msg(
      "Wait and the thread continues in the cloud with their results once they finish. Stop them and it continues now, with what they have done so far.",
    ),
  ),
  wait: resolve(msg("Wait for them")),
  stop: resolve(msg("Stop and continue now")),
});

function runningSubagents(error: unknown): number | undefined {
  const refusal = error as Partial<ThreadHandoffError> | null | undefined;
  return refusal?._tag === "ThreadHandoffError" ? refusal.runningSubagents : undefined;
}

export type ThreadCloudAction = "move" | "bringBack" | "markDone";

export const cloudActionFailureTitle = (action: ThreadCloudAction, resolve: M): string =>
  action === "move"
    ? resolve(msg("Could not continue in the cloud"))
    : action === "bringBack"
      ? resolve(msg("Could not bring this thread back"))
      : resolve(msg("Could not mark this cloud turn done"));

/** Told after Bring back when the cloud's last turn left no commit to fetch. */
export const nothingPushedCopy = (resolve: M) => ({
  title: resolve(msg("The cloud pushed nothing in its last turn")),
  description: resolve(
    msg(
      "This thread is back with the last pushed code. Changes the cloud did not push stay in its session.",
    ),
  ),
});

type PermissionAtom = (environmentId: EnvironmentId | null) => Atom.Atom<boolean>;
type CloudActionThread = CloudThread & Pick<EnvironmentThreadShell, "environmentId" | "id">;

/**
 * The cloud actions every entry point of a client shares: one at a time per thread, with the
 * same question about running subagents and the same report of a failure.
 */
export function createThreadCloudActions<E>(options: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly commands: Pick<
    ReturnType<typeof createThreadHandoffEnvironmentAtoms<never, E>>,
    "moveToCloud" | "bringBackFromCloud" | "markCloudDone" | "start"
  >;
  readonly providers: (environmentId: EnvironmentId) => ReadonlyArray<ServerProvider>;
  readonly ask: (count: number) => Promise<RunningSubagentsChoice | null>;
  readonly onFailure: (thread: ScopedThreadRef, action: ThreadCloudAction, error: unknown) => void;
  readonly onNothingPushed: (thread: ScopedThreadRef) => void;
}) {
  const { registry, commands } = options;
  const pendingAtom = Atom.make<ReadonlyMap<string, ThreadCloudAction>>(new Map()).pipe(
    Atom.keepAlive,
    Atom.withLabel("thread-cloud:pending"),
  );
  const quiet = { reportFailure: false };
  const failure = (result: AtomCommandResult<unknown, unknown>) =>
    result._tag !== "Failure" || isAtomCommandInterrupted(result)
      ? null
      : { error: squashAtomCommandFailure(result) };
  const setPending = (key: string, action: ThreadCloudAction | null) => {
    const next = new Map(registry.get(pendingAtom));
    if (action === null) next.delete(key);
    else next.set(key, action);
    registry.set(pendingAtom, next);
  };

  const move = async (thread: CloudActionThread) => {
    const { environmentId, id: threadId } = thread;
    const driver = cloudMoveDriverForThread(thread, options.providers(environmentId));
    const provider =
      driver === undefined ? {} : { providerDriver: ProviderDriverKind.make(driver) };
    const start = (stop: { readonly stopSubagents?: true }) =>
      runAtomCommand(
        registry,
        commands.moveToCloud,
        { environmentId, input: { threadId, ...provider, ...stop } },
        quiet,
      ).then(failure);
    const first = await start({});
    const count = first === null ? undefined : runningSubagents(first.error);
    if (count === undefined) return first;
    const choice = await options.ask(count);
    if (choice === null) return null;
    if (choice === "stop") return start({ stopSubagents: true });
    return runAtomCommand(
      registry,
      commands.start,
      {
        environmentId,
        input: {
          threadId,
          environmentId,
          destination: "provider-cloud",
          ...provider,
          whenIdle: true,
        },
      },
      quiet,
    ).then(failure);
  };

  const run = async (thread: CloudActionThread, action: ThreadCloudAction): Promise<void> => {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    const key = scopedThreadKey(ref);
    if (registry.get(pendingAtom).has(key)) return;
    setPending(key, action);
    const target = { environmentId: ref.environmentId, input: { threadId: ref.threadId } };
    const failed = await (
      action === "move"
        ? move(thread)
        : action === "bringBack"
          ? runAtomCommand(registry, commands.bringBackFromCloud, target, quiet).then((result) => {
              if (result._tag === "Success" && result.value.nothingPushed === true)
                options.onNothingPushed(ref);
              return failure(result);
            })
          : runAtomCommand(registry, commands.markCloudDone, target, quiet).then(failure)
    ).finally(() => setPending(key, null));
    if (failed !== null) options.onFailure(ref, action, failed.error);
  };

  /** What a thread's menus offer about the cloud now; `blocked` while a turn writes there. */
  const menuState = (thread: CloudActionThread | null) => {
    if (thread === null) return { action: undefined, blocked: true } as const;
    const permitted = (command: { readonly permissionAtom: PermissionAtom }) =>
      registry.get(command.permissionAtom(thread.environmentId));
    const pending = registry
      .get(pendingAtom)
      .has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)));
    if (thread.providerCloud !== undefined) {
      return {
        action: permitted(commands.bringBackFromCloud) ? ("bringBack" as const) : undefined,
        blocked: pending || !cloudThreadCanComeBack(thread),
      };
    }
    const offered =
      permitted(commands.moveToCloud) &&
      cloudMoveDriverForThread(thread, options.providers(thread.environmentId)) !== undefined;
    return { action: offered ? ("move" as const) : undefined, blocked: pending };
  };

  return { pendingAtom, run, menuState };
}

/** The notice above the composer of a cloud thread; null when the chat already says it all. */
export function cloudTurnNotice(
  cloud: OrchestrationV2ProviderCloudState | undefined,
  resolve: M,
): { readonly title: string; readonly description: string; readonly active: boolean } | null {
  if (cloud === undefined || cloud.status === "completed") return null;
  const active = cloudTurnIsActive(cloud);
  const antigravity = cloud.providerDriver === "antigravity-cloud";
  // A Codex turn streams into the chat like a local one, so only its end needs a notice.
  if (active && cloud.providerDriver === "codex-cloud") return null;
  const branch = cloud.branch ?? "origin";
  const vendor = antigravity
    ? "Antigravity remote"
    : `${providerCloudVendorLabel(cloud.providerDriver)} cloud`;
  return {
    active,
    title:
      cloud.status === "failed"
        ? resolve(msg`${{ vendor }} turn failed`)
        : cloud.status === "disconnected"
          ? resolve(msg`${{ vendor }} disconnected`)
          : resolve(msg`${{ vendor }} is working on this`),
    description: active
      ? antigravity
        ? resolve(
            msg`Live progress is in the terminal panel. When it returns to its prompt, CT3 Code posts the reply here and finishes the turn. It also watches ${{ branch }} for a pushed result, or choose Refresh / Mark done to finish sooner.`,
          )
        : resolve(
            msg`Its replies and changes appear here every few seconds, and its commits land on ${{ branch }}. Choose Refresh / Mark done only if the turn ended without showing it here.`,
          )
      : resolve(
          msg`Its pushed work is on ${{ branch }}. Send a message to continue in the cloud, or bring the thread back to this machine.`,
        ),
  };
}
