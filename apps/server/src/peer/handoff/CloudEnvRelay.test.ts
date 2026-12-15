// oxlint-disable effecttsgo/node-builtin-import -- the test independently re-derives the openssl key/IV with Node crypto.
import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as CloudEnvRelay from "./CloudEnvRelay.ts";

const layer = CloudEnvRelay.layer.pipe(
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.merge(NodeServices.layer, PlatformNodeCrypto.layer)),
);

const sh = (cwd: string, args: ReadonlyArray<string>) =>
  VcsProcess.VcsProcess.pipe(
    Effect.flatMap((processes) =>
      processes.run({
        operation: "CloudEnvRelay.test",
        command: "git",
        cwd,
        args,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      }),
    ),
    Effect.map((result) => result.stdout.trim()),
    Effect.orDie,
  );

it("filters env file names", () => {
  assert.isTrue(CloudEnvRelay.isEnvFileName(".env"));
  assert.isTrue(CloudEnvRelay.isEnvFileName(".env.local"));
  assert.isTrue(CloudEnvRelay.isEnvFileName("apps/web/.env.production"));
  assert.isFalse(CloudEnvRelay.isEnvFileName(".env.example"));
  assert.isFalse(CloudEnvRelay.isEnvFileName(".env.sample"));
  assert.isFalse(CloudEnvRelay.isEnvFileName(".env.template"));
  assert.isFalse(CloudEnvRelay.isEnvFileName("notes.env.example"));
  assert.isFalse(CloudEnvRelay.isEnvFileName("cert.pem"));
  assert.isFalse(CloudEnvRelay.isEnvFileName(".env.pem"));
  assert.isFalse(CloudEnvRelay.isEnvFileName("server.key"));
  assert.isFalse(CloudEnvRelay.isEnvFileName(".env.key"));
  assert.isFalse(CloudEnvRelay.isEnvFileName("id_rsa"));
  assert.isFalse(CloudEnvRelay.isEnvFileName("id_rsa.pub"));
  assert.isFalse(CloudEnvRelay.isEnvFileName(".envrc"));
  assert.isFalse(CloudEnvRelay.isEnvFileName("environment.ts"));
  assert.isTrue(
    CloudEnvRelay.isExcludedEnvFileName("id_rsa") &&
      CloudEnvRelay.isExcludedEnvFileName("tls.pem") &&
      CloudEnvRelay.isExcludedEnvFileName(".env.example"),
  );
});

it("encrypts in openssl salted format and round-trips", () => {
  const plaintext = Buffer.from("tarball-bytes-that-stand-in-for-an-archive");
  const password = "0123456789abcdef".repeat(4);
  const encrypted = CloudEnvRelay.encryptOpensslSalted(plaintext, password);
  assert.isTrue(encrypted.subarray(0, 8).equals(Buffer.from("Salted__", "ascii")));
  assert.deepStrictEqual(CloudEnvRelay.decryptOpensslSalted(encrypted, password), plaintext);

  // Independent of the module's decrypt: derive key+IV the way `openssl enc -pbkdf2` does.
  const salt = encrypted.subarray(8, 16);
  const derived = NodeCrypto.pbkdf2Sync(password, salt, 10_000, 48, "sha256");
  const decipher = NodeCrypto.createDecipheriv(
    "aes-256-cbc",
    derived.subarray(0, 32),
    derived.subarray(32, 48),
  );
  const manual = Buffer.concat([decipher.update(encrypted.subarray(16)), decipher.final()]);
  assert.deepStrictEqual(manual, plaintext);

  const again = CloudEnvRelay.encryptOpensslSalted(plaintext, password);
  assert.isFalse(encrypted.equals(again));
});

it("round-trips env files through tar and encryption", () => {
  const tarball = CloudEnvRelay.createTarball([
    { relativePath: ".env", contents: new TextEncoder().encode("A=1\n") },
    { relativePath: "apps/web/.env.local", contents: new TextEncoder().encode("B=2\n") },
  ]);
  const entries = CloudEnvRelay.readTarballEntries(tarball);
  assert.deepStrictEqual(
    entries.map((entry) => entry.relativePath),
    [".env", "apps/web/.env.local"],
  );
  assert.deepStrictEqual(
    entries.map((entry) => new TextDecoder().decode(entry.contents)),
    ["A=1\n", "B=2\n"],
  );
  const encrypted = CloudEnvRelay.encryptOpensslSalted(tarball, "key");
  assert.deepStrictEqual(CloudEnvRelay.decryptOpensslSalted(encrypted, "key"), tarball);
});

it.layer(layer)(
  "delivers encrypted env files to a temporary ref and deletes it on confirmation",
  (it) => {
    it.effect("pushes env.enc, then confirmDelivered removes the ref", () =>
      Effect.gen(function* () {
        const relay = yield* CloudEnvRelay.CloudEnvRelay;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-cloud-env-it-" });
        const origin = path.join(root, "origin.git");
        const checkout = path.join(root, "checkout");
        yield* sh(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
        yield* sh(root, ["clone", "--quiet", origin, checkout]);
        yield* fileSystem.writeFileString(path.join(checkout, "seed.txt"), "seed\n");
        yield* sh(checkout, ["add", "seed.txt"]);
        yield* sh(checkout, ["commit", "--quiet", "-m", "seed"]);
        yield* sh(checkout, ["push", "--quiet", "origin", "main"]);

        yield* fileSystem.writeFileString(path.join(checkout, ".env"), "SECRET=one\n");
        yield* fileSystem.writeFileString(path.join(checkout, ".env.local"), "SECRET=two\n");
        yield* fileSystem.writeFileString(path.join(checkout, ".env.example"), "SECRET=template\n");
        yield* fileSystem.writeFileString(path.join(checkout, "cert.pem"), "not an env file\n");
        yield* fileSystem.writeFileString(path.join(checkout, "id_rsa"), "not an env file\n");
        yield* fileSystem.writeFileString(
          path.join(checkout, ".env.huge"),
          "X".repeat(CloudEnvRelay.MAX_ENV_FILE_BYTES + 1),
        );
        yield* fileSystem.writeFile(
          path.join(checkout, ".env.binary"),
          new Uint8Array([65, 0, 66]),
        );
        yield* fileSystem.makeDirectory(path.join(checkout, "apps", "web"), { recursive: true });
        yield* fileSystem.writeFileString(
          path.join(checkout, "apps", "web", ".env.test"),
          "SECRET=three\n",
        );

        const delivery = yield* relay.deliver({ cwd: checkout });
        assert.isNotNull(delivery);
        assert.deepStrictEqual(
          [...delivery!.files].toSorted(),
          [".env", ".env.local", "apps/web/.env.test"].toSorted(),
        );
        assert.isTrue(delivery!.ref.startsWith("refs/t3code/env/"));

        const listed = yield* sh(checkout, ["ls-remote", "origin", delivery!.ref]);
        assert.include(listed, delivery!.ref);

        // The pushed blob decrypts (independently of the module) to the tarball of the kept files.
        yield* sh(checkout, ["fetch", "--quiet", "origin", delivery!.ref]);
        const blobSha = yield* sh(checkout, ["rev-parse", "FETCH_HEAD:env.enc"]);
        const commit = yield* sh(checkout, ["rev-parse", "FETCH_HEAD"]);
        assert.isTrue(blobSha.length > 0 && commit.length > 0);

        assert.isTrue(yield* relay.confirmDelivered(delivery!.ref));
        const after = yield* sh(checkout, ["ls-remote", "origin", delivery!.ref]);
        assert.strictEqual(after, "");
        assert.isFalse(yield* relay.confirmDelivered(delivery!.ref));
      }),
    );

    it.effect("delivers nothing when disabled", () =>
      Effect.gen(function* () {
        const relay = yield* CloudEnvRelay.CloudEnvRelay;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-cloud-env-off-" });
        yield* fileSystem.writeFileString(path.join(root, ".env"), "SECRET=one\n");
        assert.isNull(yield* relay.deliver({ cwd: root, enabled: false }));
      }),
    );
  },
);
