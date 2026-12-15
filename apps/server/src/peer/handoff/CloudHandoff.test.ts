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

it("formats the opening message with checkout, env decrypt, summary, task, and push-back", () => {
  const opening = CloudHandoff.formatCloudOpeningMessage({
    providerDriver: "codex-cloud",
    branch: "t3code/cloud/abcd1234",
    envDelivery: { ref: "refs/t3code/env/deadbeef", key: "s3cr3t-key" },
    summary: "- User: fix billing\n- Assistant: on it",
    task: "Refactor billing and open a PR",
  });
  assert.include(
    opening,
    "git fetch origin t3code/cloud/abcd1234 && git checkout -b t3code/cloud/abcd1234 FETCH_HEAD",
  );
  assert.include(
    opening,
    "git fetch origin refs/t3code/env/deadbeef && git show FETCH_HEAD:env.enc | openssl enc -d -aes-256-cbc -pbkdf2 -pass pass:s3cr3t-key | tar -xf -",
  );
  assert.include(opening, '"env ok"');
  assert.include(opening, "- User: fix billing\n- Assistant: on it");
  assert.include(opening, "Your task: Refactor billing and open a PR");
  assert.include(opening, "push them to t3code/cloud/abcd1234 on origin");
});

it("omits the env step when nothing was delivered and defaults the task", () => {
  const opening = CloudHandoff.formatCloudOpeningMessage({
    providerDriver: "antigravity-cloud",
    branch: "t3code/cloud/abcd1234",
    envDelivery: null,
    summary: "- User: hi",
  });
  assert.notInclude(opening, "openssl");
  assert.include(opening, "git fetch origin t3code/cloud/abcd1234");
  assert.include(opening, "Continue where the thread left off.");
});

it("clones the repository first for Antigravity remote, which starts with no repo", () => {
  const opening = CloudHandoff.formatCloudOpeningMessage({
    providerDriver: "antigravity-cloud",
    branch: "t3code/cloud/abcd1234",
    remoteUrl: "https://github.com/indkhan/ct3code.git",
    envDelivery: null,
    summary: "- User: hi",
  });
  assert.include(
    opening,
    "git clone https://github.com/indkhan/ct3code.git && cd ct3code && git fetch origin t3code/cloud/abcd1234 && git checkout -b t3code/cloud/abcd1234 FETCH_HEAD",
  );
});

it("says Claude cloud starts on the branch", () => {
  const opening = CloudHandoff.formatCloudOpeningMessage({
    providerDriver: "claude-cloud",
    branch: "t3code/cloud/abcd1234",
    summary: "- User: hi",
    task: "ship it",
  });
  assert.include(opening, "you are already on t3code/cloud/abcd1234");
  assert.notInclude(opening, "checkout -b");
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
