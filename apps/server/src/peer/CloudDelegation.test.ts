import { ProviderDriverKind, ProjectId } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as CloudDelegation from "./CloudDelegation.ts";
import * as CloudEnvRelay from "./handoff/CloudEnvRelay.ts";
import * as CloudHandoff from "./handoff/CloudHandoff.ts";
import * as ServerSettings from "../serverSettings.ts";

describe("cloudBranchForCommandId", () => {
  it("names the branch from the command id's last segment", () => {
    assert.equal(
      CloudDelegation.cloudBranchForCommandId("command:mcp:ns:delegate-task:key-ABCD1234"),
      "t3code/cloud/abcd1234",
    );
    assert.equal(CloudDelegation.cloudBranchForCommandId("---"), "t3code/cloud/child");
  });
});

describe("cloudChildTaskText", () => {
  const task = "Fix the billing webhook.";
  it("opens each cloud with its own first step, the env step, and the task", () => {
    const envDelivery = {
      ref: "refs/t3code/env/abc123",
      envId: "abc123",
      key: "deadbeef",
      files: [".env"],
    };
    const codex = CloudDelegation.cloudChildTaskText({
      providerDriver: "codex-cloud",
      branch: "t3code/cloud/abcd1234",
      envDelivery,
      task,
    });
    assert.include(codex, "git fetch origin t3code/cloud/abcd1234");
    assert.include(codex, "refs/t3code/env/abc123");
    assert.include(codex, task);

    const claude = CloudDelegation.cloudChildTaskText({
      providerDriver: "claude-cloud",
      branch: "t3code/cloud/abcd1234",
      envDelivery: null,
      task,
    });
    assert.include(claude, "already on t3code/cloud/abcd1234");
    assert.notInclude(claude, "refs/t3code/env");
    assert.include(claude, task);

    const antigravity = CloudDelegation.cloudChildTaskText({
      providerDriver: "antigravity-cloud",
      branch: "t3code/cloud/abcd1234",
      remoteUrl: "https://github.com/acme/app.git",
      envDelivery: null,
      task,
    });
    assert.include(antigravity, "git clone https://github.com/acme/app.git");
    assert.include(antigravity, "git fetch origin t3code/cloud/abcd1234");
    assert.include(antigravity, task);
  });
});

describe("CloudDelegation.prepareCloudChild", () => {
  it.effect("snapshots the parent checkout and delivers env files when forwarding is on", () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make<ReadonlyArray<unknown>>([]);
      const die = () => Effect.die("unused in this test");
      const layer = CloudDelegation.layer.pipe(
        Layer.provide(
          Layer.succeed(CloudHandoff.CloudHandoff, {
            moveToCloud: die,
            bringBack: die,
            markCloudTurnDone: die,
            refreshCloudStatus: die,
            cleanupCloudBranch: die,
            snapshotAndPush: (input) =>
              Ref.update(calls, (seen) => [...seen, input]).pipe(
                Effect.as({ commit: "abc1234commit", remoteUrl: "https://github.com/acme/app" }),
              ),
            start_: die,
          }),
        ),
        Layer.provide(
          Layer.succeed(CloudEnvRelay.CloudEnvRelay, {
            discover: die,
            deliver: (input) =>
              Ref.update(calls, (seen) => [
                ...seen,
                { cwd: input.cwd, enabled: input.enabled },
              ]).pipe(
                Effect.as({
                  ref: "refs/t3code/env/abc123",
                  envId: "abc123",
                  key: "deadbeef",
                  files: [".env"] as ReadonlyArray<string>,
                }),
              ),
            confirmDelivered: die,
          }),
        ),
        Layer.provide(ServerSettings.layerTest()),
      );
      const preparation = yield* Effect.gen(function* () {
        const service = yield* CloudDelegation.CloudDelegation;
        return yield* service.prepareCloudChild({
          cwd: "/home/user/app",
          projectId: ProjectId.make("project:1"),
          branch: "t3code/cloud/abcd1234",
        });
      }).pipe(Effect.provide(layer));
      assert.equal(preparation.commit, "abc1234commit");
      assert.equal(preparation.branch, "t3code/cloud/abcd1234");
      assert.equal(preparation.envDelivery?.ref, "refs/t3code/env/abc123");
      assert.deepEqual(yield* Ref.get(calls), [
        { cwd: "/home/user/app", branch: "t3code/cloud/abcd1234" },
        { cwd: "/home/user/app", enabled: true },
      ]);
    }),
  );

  it("keeps the driver maps the delegation resolves through", () => {
    assert.equal(
      CloudHandoff.cloudDriverForLocalDriver("codex"),
      ProviderDriverKind.make("codex-cloud"),
    );
    assert.isUndefined(CloudHandoff.cloudDriverForLocalDriver("cursor"));
  });
});
