import type { ProviderDriverKind, ServerProvider } from "@t3tools/contracts";

/** Vendor clouds offered by the Cloud workspace mode, in picker order. */
export const CLOUD_PROVIDER_DRIVER_KINDS = [
  "codex-cloud",
  "claude-cloud",
  "antigravity-cloud",
] as const;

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

/** The cloud driver each local driver can move a thread to. Mirrors web's GitActionsControl.logic. */
export const LOCAL_TO_CLOUD_DRIVER_KINDS: Readonly<Record<string, string>> = {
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

export function providerCloudVendorLabel(driverKind: string): string {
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

export type { ProviderDriverKind };
