import { assert, it } from "@effect/vitest";

import * as CloudHandoff from "./CloudHandoff.ts";

it("maps local drivers to their cloud counterparts", () => {
  assert.strictEqual(CloudHandoff.cloudDriverForLocalDriver("codex"), "codex-cloud");
  assert.strictEqual(CloudHandoff.cloudDriverForLocalDriver("claudeAgent"), "claude-cloud");
  assert.strictEqual(CloudHandoff.cloudDriverForLocalDriver("antigravity"), "antigravity-cloud");
  assert.isUndefined(CloudHandoff.cloudDriverForLocalDriver("cursor"));
  assert.isUndefined(CloudHandoff.cloudDriverForLocalDriver(undefined as never));
});

it("maps cloud drivers back to their local drivers", () => {
  assert.strictEqual(CloudHandoff.localDriverForProviderCloudDriver("codex-cloud"), "codex");
  assert.strictEqual(CloudHandoff.localDriverForProviderCloudDriver("claude-cloud"), "claudeAgent");
  assert.strictEqual(
    CloudHandoff.localDriverForProviderCloudDriver("antigravity-cloud"),
    "antigravity",
  );
  assert.isUndefined(CloudHandoff.localDriverForProviderCloudDriver("codex"));
});

it("derives the temporary cloud branch from the thread id", () => {
  assert.strictEqual(
    CloudHandoff.cloudBranchForThread("thread-id-1234ABCD"),
    "t3code/cloud/1234abcd",
  );
  assert.strictEqual(CloudHandoff.cloudBranchForThread("---"), "t3code/cloud/thread");
});

it("formats the visible opening message as context and task only", () => {
  const opening = CloudHandoff.formatCloudOpeningMessage({
    summary: "- User: fix billing\n- Assistant: on it",
    task: "Refactor billing and open a PR",
  });
  assert.include(opening, "- User: fix billing\n- Assistant: on it");
  assert.include(opening, "Your task: Refactor billing and open a PR");
  assert.notInclude(opening, "git fetch");
  assert.notInclude(opening, "openssl");
});

it("defaults the task when none is given", () => {
  const opening = CloudHandoff.formatCloudOpeningMessage({ summary: "- User: hi" });
  assert.include(opening, "Continue where the thread left off.");
});

it("summarizes the conversation newest-first within a budget", () => {
  const summary = CloudHandoff.summarizeConversation([
    { role: "user", text: "first" },
    { role: "assistant", text: "second" },
    { role: "system", text: "ignored" },
    { role: "user", text: "  spaced   out  " },
    { role: "assistant", text: "" },
  ]);
  assert.strictEqual(summary, "- User: first\n- Assistant: second\n- User: spaced out");
  assert.strictEqual(
    CloudHandoff.summarizeConversation([{ role: "system", text: "only" }]),
    "- No earlier messages.",
  );
});
