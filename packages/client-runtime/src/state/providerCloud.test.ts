import { describe, expect, it } from "vite-plus/test";

import {
  cloudDriverForLocalDriverKind,
  isCloudProviderDriverKind,
  isProviderCloudProvider,
  providerCloudGitHubSetup,
  providerCloudShowsMarkDone,
  providerCloudVendorLabel,
  pullRequestUrlForBranch,
} from "./providerCloud.ts";

describe("providerCloud", () => {
  it("maps local drivers to their cloud drivers", () => {
    expect(cloudDriverForLocalDriverKind("codex")).toBe("codex-cloud");
    expect(cloudDriverForLocalDriverKind("claudeAgent")).toBe("claude-cloud");
    expect(cloudDriverForLocalDriverKind("antigravity")).toBe("antigravity-cloud");
    expect(cloudDriverForLocalDriverKind("pi")).toBeUndefined();
    expect(cloudDriverForLocalDriverKind(undefined)).toBeUndefined();
  });

  it("names cloud drivers and their vendors", () => {
    expect(isCloudProviderDriverKind("codex-cloud")).toBe(true);
    expect(isCloudProviderDriverKind("codex")).toBe(false);
    expect(providerCloudVendorLabel("claude-cloud")).toBe("Claude Code");
    expect(providerCloudVendorLabel("antigravity-cloud")).toBe("Antigravity");
    expect(providerCloudVendorLabel("codex-cloud")).toBe("Codex");
  });

  it("offers Mark done only where a turn can end without a push", () => {
    expect(providerCloudShowsMarkDone("claude-cloud")).toBe(true);
    expect(providerCloudShowsMarkDone("antigravity-cloud")).toBe(true);
    expect(providerCloudShowsMarkDone("codex-cloud")).toBe(false);
    expect(providerCloudShowsMarkDone(undefined)).toBe(false);
  });

  it("recognizes hidden cloud providers", () => {
    expect(isProviderCloudProvider({ executionLocation: "provider-cloud" })).toBe(true);
    expect(isProviderCloudProvider({ parentDriver: "codex" as never })).toBe(true);
    expect(isProviderCloudProvider({ executionLocation: "local" })).toBe(false);
    expect(isProviderCloudProvider({})).toBe(false);
  });

  it("builds PR urls from remote shapes", () => {
    expect(pullRequestUrlForBranch("git@github.com:owner/repo.git", "feat/x")).toBe(
      "https://github.com/owner/repo/pull/new/feat/x",
    );
    expect(pullRequestUrlForBranch("https://github.com/owner/repo.git", "feat/x")).toBe(
      "https://github.com/owner/repo/pull/new/feat/x",
    );
    expect(pullRequestUrlForBranch("ssh://git@github.com/owner/repo.git", "feat/x")).toBe(
      "https://github.com/owner/repo/pull/new/feat/x",
    );
    expect(pullRequestUrlForBranch(null, "feat/x")).toBeNull();
    expect(pullRequestUrlForBranch("https://github.com/owner/repo", null)).toBeNull();
  });

  it("describes cloud GitHub setup for each cloud-capable provider", () => {
    const resolve = ((entry: unknown) =>
      typeof entry === "string"
        ? entry
        : String((entry as { readonly d?: string; readonly m?: string })?.d ?? entry)) as never;
    const claude = providerCloudGitHubSetup("claudeAgent", resolve);
    expect(claude?.url).toBe("https://github.com/apps/claude/installations/select_target");
    expect(claude?.command).toBeUndefined();
    const codex = providerCloudGitHubSetup("codex", resolve);
    expect(codex?.url).toBe("https://chatgpt.com/codex/settings/environments");
    const antigravity = providerCloudGitHubSetup("antigravity", resolve);
    expect(antigravity?.url).toBe("https://antigravity.google/docs/remote-agents");
    expect(antigravity?.command).toBe("agy --remote-agent");
    expect(providerCloudGitHubSetup("pi", resolve)).toBeNull();
    expect(providerCloudGitHubSetup(undefined, resolve)).toBeNull();
  });
});
