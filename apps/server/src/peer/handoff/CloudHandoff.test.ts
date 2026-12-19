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

it("gives a second move its own branch instead of one origin already holds", () => {
  const held = (...names: ReadonlyArray<string>) =>
    new Map(names.map((name) => [`refs/heads/${name}`, "sha"]));
  assert.strictEqual(CloudHandoff.nextCloudBranch("t3code/cloud/a", held()), "t3code/cloud/a");
  assert.strictEqual(
    CloudHandoff.nextCloudBranch("t3code/cloud/a", held("t3code/cloud/a", "t3code/cloud/a-2")),
    "t3code/cloud/a-3",
  );
});
