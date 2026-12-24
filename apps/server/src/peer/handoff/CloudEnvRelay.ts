// oxlint-disable effecttsgo/node-builtin-import -- OpenSSL `enc` salted AES-256-CBC encryption is a Node crypto primitive with no Effect equivalent; it stays at this adapter boundary.
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { T3_PROJECT_FILE_NAME } from "@t3tools/contracts/t3ProjectFile";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import * as NodeCrypto from "node:crypto";
import * as NodeZlib from "node:zlib";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import * as VcsProcess from "../../vcs/VcsProcess.ts";

/** How long an encrypted env ref may live on origin before T3 deletes it unread. */
const CLOUD_ENV_RELAY_TTL_MS = 10 * 60_000;
/** History waits for a cloud session to boot and install before the agent reads it. */
const CLOUD_CONTEXT_RELAY_TTL_MS = 30 * 60_000;
/** A server that stopped before a ref's deadline leaves it on origin; the next delivery removes it. */
const STALE_REF_MS = 2 * 60 * 60_000;
const RELAY_REF_PREFIX = "refs/t3code/env/";

export const MAX_ENV_FILE_BYTES = 256 * 1024;
const MAX_ENV_TOTAL_BYTES = 1024 * 1024;
const MAX_WALK_DEPTH = 4;
const MAX_WALK_ENTRIES = 4_096;

const SKIP_WALK_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  ".turbo",
  ".t3",
  "target",
  ".venv",
  "__pycache__",
]);

const IDENTITY_ENV: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: "T3 Code",
  GIT_AUTHOR_EMAIL: "t3code@users.noreply.github.com",
  GIT_COMMITTER_NAME: "T3 Code",
  GIT_COMMITTER_EMAIL: "t3code@users.noreply.github.com",
  GIT_TERMINAL_PROMPT: "0",
  GCM_INTERACTIVE: "never",
};

export class CloudEnvRelayError extends Schema.TaggedError<CloudEnvRelayError>()(
  "CloudEnvRelayError",
  {
    operation: Schema.Literals(["discover", "read", "encrypt", "push", "delete-ref"]),
    ref: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Cloud env relay failed during ${this.operation}.`;
  }
}

const isCloudEnvRelayError = Schema.is(CloudEnvRelayError);

export interface CloudEnvFile {
  /** Workspace-relative POSIX path, as it lands in the cloud checkout. */
  readonly relativePath: string;
  readonly contents: Uint8Array;
}

export interface CloudEnvDelivery {
  readonly ref: string;
  readonly envId: string;
  readonly key: string;
  readonly files: ReadonlyArray<string>;
}

const baseName = (relativePath: string): string =>
  relativePath.split(/[\\/]/).at(-1) ?? relativePath;

/** Names that never forward, whatever they are named: templates, sample values, and key material. */
export function isExcludedEnvFileName(fileName: string): boolean {
  const name = baseName(fileName).toLowerCase();
  return (
    name.endsWith(".example") ||
    name.endsWith(".sample") ||
    name.endsWith(".template") ||
    name.endsWith(".pem") ||
    name.endsWith(".key") ||
    name.startsWith("id_rsa") ||
    name.startsWith("id_dsa") ||
    name.startsWith("id_ecdsa") ||
    name.startsWith("id_ed25519")
  );
}

/** `.env` and `.env.*` files only, minus the excluded names above. */
export function isEnvFileName(fileName: string): boolean {
  const name = baseName(fileName);
  if (isExcludedEnvFileName(name)) return false;
  return name === ".env" || name.startsWith(".env.");
}

function isBinaryContents(contents: Uint8Array): boolean {
  const limit = Math.min(contents.length, 8_192);
  for (let index = 0; index < limit; index++) {
    if (contents[index] === 0) return true;
  }
  return false;
}

const writeOctal = (header: Buffer, offset: number, length: number, value: number): void => {
  const text = value.toString(8).padStart(length - 1, "0");
  header.write(text.slice(-(length - 1)), offset, length - 1, "ascii");
  header[offset + length - 1] = 0;
};

const splitTarPath = (relativePath: string): { readonly name: string; readonly prefix: string } => {
  if (relativePath.length <= 100) return { name: relativePath, prefix: "" };
  for (let slash = relativePath.length - 1; slash > 0; slash--) {
    if (relativePath[slash] !== "/") continue;
    const name = relativePath.slice(slash + 1);
    const prefix = relativePath.slice(0, slash);
    if (name.length <= 100 && prefix.length <= 155) return { name, prefix };
  }
  throw new Error(`Path is too long for a tar archive: ${relativePath}`);
};

/** A minimal ustar archive: the cloud extracts it with `tar -xf -`, so no tar binary is needed here. */
export function createTarball(
  entries: ReadonlyArray<CloudEnvFile & { readonly mtimeMs?: number }>,
): Buffer {
  let totalSize = 1024;
  for (const entry of entries) {
    totalSize += 512 + Math.ceil(entry.contents.length / 512) * 512;
  }
  const padded = Buffer.alloc(Math.ceil(totalSize / 10_240) * 10_240, 0);
  let offset = 0;
  for (const entry of entries) {
    const { name, prefix } = splitTarPath(entry.relativePath);
    const header = padded.subarray(offset, offset + 512);
    header.write(name, 0, 100, "utf8");
    writeOctal(header, 100, 8, 0o644);
    writeOctal(header, 108, 8, 0);
    writeOctal(header, 116, 8, 0);
    writeOctal(header, 124, 12, entry.contents.length);
    writeOctal(header, 136, 12, Math.floor((entry.mtimeMs ?? 0) / 1000));
    header.fill(0x20, 148, 156);
    header.write("0", 156, "ascii");
    header.write("ustar\0", 257, "ascii");
    header.write("00", 263, "ascii");
    if (prefix.length > 0) header.write(prefix, 345, 155, "utf8");
    let checksum = 0;
    for (const byte of header) checksum += byte;
    header.write(checksum.toString(8).padStart(6, "0"), 148, 6, "ascii");
    header[154] = 0;
    header[155] = 0x20;
    offset += 512;
    padded.set(entry.contents, offset);
    offset += Math.ceil(entry.contents.length / 512) * 512;
  }
  return padded;
}

/** Reads back a tarball from `createTarball`; used by tests to verify the round-trip. */
export function readTarballEntries(archive: Uint8Array): Array<CloudEnvFile> {
  const entries: Array<CloudEnvFile> = [];
  let offset = 0;
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = new TextDecoder().decode(header.subarray(0, 100)).replace(/\0.*$/, "");
    const prefix = new TextDecoder().decode(header.subarray(345, 500)).replace(/\0.*$/, "");
    const size = Number.parseInt(
      new TextDecoder().decode(header.subarray(124, 136)).replace(/\0.*$/, "").trim() || "0",
      8,
    );
    offset += 512;
    const contents = archive.slice(offset, offset + size);
    entries.push({ relativePath: prefix.length > 0 ? `${prefix}/${name}` : name, contents });
    offset += Math.ceil(size / 512) * 512;
  }
  return entries;
}

const OPENSSL_MAGIC = Buffer.from("Salted__", "ascii");
const PBKDF2_ITERATIONS = 10_000;

const deriveKeyAndIv = (password: string, salt: Buffer): { key: Buffer; iv: Buffer } => {
  const derived = NodeCrypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 48, "sha256");
  return { key: derived.subarray(0, 32), iv: derived.subarray(32, 48) };
};

const deriveKeyAndIvAsync = (
  password: string,
  salt: Buffer,
): Promise<{ key: Buffer; iv: Buffer }> =>
  new Promise((resolve, reject) => {
    NodeCrypto.pbkdf2(password, salt, PBKDF2_ITERATIONS, 48, "sha256", (err, derived) => {
      if (err) reject(err);
      else resolve({ key: derived.subarray(0, 32), iv: derived.subarray(32, 48) });
    });
  });

const gzipAsync = (input: Uint8Array): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    NodeZlib.gzip(input, (err, output) => {
      if (err) reject(err);
      else resolve(output);
    });
  });

async function encryptOpensslSaltedAsync(
  plaintext: Uint8Array,
  password: string,
  salt: Buffer = NodeCrypto.randomBytes(8),
): Promise<Buffer> {
  const { key, iv } = await deriveKeyAndIvAsync(password, salt);
  const cipher = NodeCrypto.createCipheriv("aes-256-cbc", key, iv);
  return Buffer.concat([OPENSSL_MAGIC, salt, cipher.update(plaintext), cipher.final()]);
}

/**
 * OpenSSL `enc -aes-256-cbc -pbkdf2` format (`Salted__` + salt + ciphertext), so the cloud can
 * decrypt with stock openssl and no local openssl binary is needed here.
 */
export function encryptOpensslSalted(
  plaintext: Uint8Array,
  password: string,
  salt: Buffer = NodeCrypto.randomBytes(8),
): Buffer {
  const { key, iv } = deriveKeyAndIv(password, salt);
  const cipher = NodeCrypto.createCipheriv("aes-256-cbc", key, iv);
  return Buffer.concat([OPENSSL_MAGIC, salt, cipher.update(plaintext), cipher.final()]);
}

export function decryptOpensslSalted(ciphertext: Uint8Array, password: string): Buffer {
  const bytes = Buffer.from(ciphertext);
  if (bytes.length < 16 || !bytes.subarray(0, 8).equals(OPENSSL_MAGIC)) {
    throw new Error("Encrypted env blob has no openssl salt header.");
  }
  const { key, iv } = deriveKeyAndIv(password, bytes.subarray(8, 16));
  const decipher = NodeCrypto.createDecipheriv("aes-256-cbc", key, iv);
  return Buffer.concat([decipher.update(bytes.subarray(16)), decipher.final()]);
}

const cloudEnvRefForId = (envId: string): string => `${RELAY_REF_PREFIX}${envId}`;

/** Relay refs on origin whose id says they outlived every deadline. */
function staleRelayRefs(listing: string, nowMs: number): ReadonlyArray<string> {
  return listing.split(/\r?\n/u).flatMap((line) => {
    const ref = line.split("\t")[1]?.trim() ?? "";
    const stamp = /^refs\/t3code\/env\/([0-9a-z]+)-[0-9a-f]+$/u.exec(ref)?.[1];
    return stamp !== undefined && nowMs - Number.parseInt(stamp, 36) > STALE_REF_MS ? [ref] : [];
  });
}

/** Where a cloud checkout keeps the thread's earlier history: inside `.git`, so it is never committed. */
const CLOUD_CONTEXT_DIR = "$(git rev-parse --git-dir)/ct3-context";

/** The step that unpacks a delivered history. The key is only ever in the prompt. */
export function cloudContextFetchStep(delivery: {
  readonly ref: string;
  readonly key: string;
}): string {
  return `mkdir -p "${CLOUD_CONTEXT_DIR}" && git fetch -q origin ${delivery.ref} && git show FETCH_HEAD:env.enc | openssl enc -d -aes-256-cbc -pbkdf2 -pass pass:${delivery.key} | tar -xzf - -C "${CLOUD_CONTEXT_DIR}"`;
}

/** The decrypt step the opening prompt gives the cloud agent. */
function cloudEnvDecryptStep(ref: string, key: string): string {
  return `Env files: git fetch origin ${ref} && git show FETCH_HEAD:env.enc | openssl enc -d -aes-256-cbc -pbkdf2 -pass pass:${key} | tar -xf -. Never print, log or commit the env files, then reply "env ok".`;
}

interface PendingEnvDelivery {
  readonly ref: string;
  readonly key: string;
  readonly threadId?: ThreadId;
  readonly deleteRef: Effect.Effect<void, CloudEnvRelayError>;
  fiber: Fiber.Fiber<void, CloudEnvRelayError> | null;
}

const pendingByRef = new Map<string, PendingEnvDelivery>();
const pendingRefByThread = new Map<string, string>();

/**
 * The decrypt step for a delivered ref while it is still pending, or null once it expired or was
 * confirmed. The key lives only here, never in the stored thread, so clients never receive it.
 */
export function cloudEnvDecryptStepForRef(ref: string | undefined): string | null {
  const entry = ref === undefined ? undefined : pendingByRef.get(ref);
  return entry === undefined ? null : cloudEnvDecryptStep(entry.ref, entry.key);
}

const takePending = (entry: PendingEnvDelivery): void => {
  pendingByRef.delete(entry.ref);
  if (entry.threadId !== undefined && pendingRefByThread.get(entry.threadId) === entry.ref) {
    pendingRefByThread.delete(entry.threadId);
  }
};

/**
 * Deletes a delivered env ref now. Process-wide because the cloud adapter sees the agent's
 * "env ok" reply far from the service that pushed the ref; one server process owns both.
 */
export const confirmPendingEnvDelivery = Effect.fn("CloudEnvRelay.confirmPendingEnvDelivery")(
  function* (input: {
    readonly ref?: string | undefined;
    readonly threadId?: ThreadId | undefined;
  }) {
    const ref =
      input.ref ??
      (input.threadId === undefined ? undefined : pendingRefByThread.get(input.threadId));
    if (ref === undefined) return false;
    const entry = pendingByRef.get(ref);
    if (entry === undefined) return false;
    takePending(entry);
    if (entry.fiber !== null) {
      yield* Fiber.interrupt(entry.fiber).pipe(Effect.ignore);
    }
    return yield* entry.deleteRef.pipe(
      Effect.as(true),
      Effect.catchCause((cause) =>
        Effect.logWarning("Cloud env relay could not delete the env ref", {
          ref,
          cause: String(cause),
        }).pipe(Effect.as(false)),
      ),
    );
  },
);

export class CloudEnvRelay extends Context.Service<
  CloudEnvRelay,
  {
    /** Env files under `cwd` that may forward: `.env*` only, never templates, keys, binary or huge files. */
    readonly discover: (
      cwd: string,
    ) => Effect.Effect<ReadonlyArray<CloudEnvFile>, CloudEnvRelayError>;
    /**
     * Encrypts `cwd`'s env files and pushes them as an orphan commit to a temporary ref on
     * origin, scheduling its deletion. Null when disabled, opted out in t3.json, or no files qualify.
     */
    readonly deliver: (input: {
      readonly cwd: string;
      readonly threadId?: ThreadId | undefined;
      readonly enabled?: boolean | undefined;
    }) => Effect.Effect<CloudEnvDelivery | null, CloudEnvRelayError>;
    /** Encrypts and pushes a thread's earlier history the same way, for `cloudContextFetchStep`. */
    readonly deliverContext: (input: {
      readonly cwd: string;
      readonly files: ReadonlyArray<CloudEnvFile>;
    }) => Effect.Effect<{ readonly ref: string; readonly key: string }, CloudEnvRelayError>;
    /** Deletes a delivered ref now; false when this process has no pending delivery for it. */
    readonly confirmDelivered: (ref: string) => Effect.Effect<boolean, CloudEnvRelayError>;
  }
>()("t3/peer/handoff/CloudEnvRelay") {}

const make = Effect.gen(function* () {
  const processes = yield* VcsProcess.VcsProcess;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const relayScope = yield* Scope.Scope;

  const git = (
    cwd: string,
    args: ReadonlyArray<string>,
    options: { readonly env?: NodeJS.ProcessEnv; readonly stdin?: string } = {},
  ) =>
    processes
      .run({
        operation: "CloudEnvRelay",
        command: "git",
        cwd,
        args,
        timeoutMs: 60_000,
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
      })
      .pipe(
        Effect.map((result) => result.stdout.trim()),
        Effect.mapError((cause) => new CloudEnvRelayError({ operation: "push", cause })),
      );

  const deleteRef = (cwd: string, ref: string) =>
    git(cwd, ["push", "origin", `:${ref}`], { env: IDENTITY_ENV }).pipe(
      Effect.asVoid,
      Effect.mapError((cause) => new CloudEnvRelayError({ operation: "delete-ref", ref, cause })),
    );

  const discover: CloudEnvRelay["Service"]["discover"] = Effect.fn("CloudEnvRelay.discover")(
    function* (cwd) {
      const files: Array<CloudEnvFile> = [];
      let visited = 0;
      let totalBytes = 0;
      const walk: (
        dir: string,
        relativeDir: string,
        depth: number,
      ) => Effect.Effect<void, CloudEnvRelayError> = Effect.fnUntraced(function* (
        dir: string,
        relativeDir: string,
        depth: number,
      ) {
        const names = yield* fileSystem
          .readDirectory(dir)
          .pipe(
            Effect.mapError((cause) => new CloudEnvRelayError({ operation: "discover", cause })),
          );
        for (const name of names.toSorted()) {
          if (visited++ > MAX_WALK_ENTRIES) return;
          const absolute = path.join(dir, name);
          const relative = relativeDir.length > 0 ? `${relativeDir}/${name}` : name;
          const info = yield* fileSystem
            .stat(absolute)
            .pipe(
              Effect.mapError((cause) => new CloudEnvRelayError({ operation: "discover", cause })),
            );
          if (info.type === "Directory") {
            if (depth < MAX_WALK_DEPTH && !SKIP_WALK_DIRS.has(name)) {
              yield* walk(absolute, relative, depth + 1);
            }
            continue;
          }
          if (info.type !== "File" || !isEnvFileName(name)) continue;
          if (info.size > ByteSize.bytes(MAX_ENV_FILE_BYTES)) continue;
          const contents = yield* fileSystem
            .readFile(absolute)
            .pipe(Effect.mapError((cause) => new CloudEnvRelayError({ operation: "read", cause })));
          if (contents.length === 0 || isBinaryContents(contents)) continue;
          if (totalBytes + contents.length > MAX_ENV_TOTAL_BYTES) continue;
          totalBytes += contents.length;
          files.push({ relativePath: relative, contents });
        }
      });
      yield* walk(cwd, "", 0);
      return files;
    },
  );

  const optedOutInProjectFile = Effect.fnUntraced(function* (cwd: string) {
    const contents = yield* fileSystem
      .readFileString(path.join(cwd, T3_PROJECT_FILE_NAME))
      .pipe(Effect.orElseSucceed(() => null));
    return contents !== null && parseT3ProjectFile(contents)?.forwardEnvToProviderCloud === false;
  });

  const STALE_REF_CLEANUP_COOLDOWN_MS = 30 * 60_000;
  const lastStaleCleanupByCwd = new Map<string, number>();

  const removeStaleRefs = Effect.fnUntraced(
    function* (cwd: string) {
      const now = yield* Clock.currentTimeMillis;
      const last = lastStaleCleanupByCwd.get(cwd) ?? 0;
      if (now - last < STALE_REF_CLEANUP_COOLDOWN_MS) return;
      lastStaleCleanupByCwd.set(cwd, now);
      const listing = yield* git(cwd, ["ls-remote", "origin", `${RELAY_REF_PREFIX}*`], {
        env: IDENTITY_ENV,
      });
      const stale = staleRelayRefs(listing, now);
      if (stale.length === 0) return;
      yield* git(cwd, ["push", "origin", ...stale.map((ref) => `:${ref}`)], { env: IDENTITY_ENV });
    },
    Effect.ignoreCause({ log: true }),
  );

  /** Pushes an encrypted archive as an orphan commit to a temporary ref, and schedules its deletion. */
  const pushEncrypted = Effect.fn("CloudEnvRelay.pushEncrypted")(function* (input: {
    readonly cwd: string;
    readonly archive: () => Promise<Uint8Array>;
    readonly ttlMs: number;
    readonly threadId?: ThreadId | undefined;
    readonly trackPending?: boolean | undefined;
  }) {
    const { cwd, threadId } = input;
    yield* removeStaleRefs(cwd).pipe(Effect.forkIn(relayScope));
    const key = NodeCrypto.randomBytes(32).toString("hex");
    const stamp = (yield* Clock.currentTimeMillis).toString(36);
    const envId = `${stamp}-${NodeCrypto.randomBytes(8).toString("hex")}`;
    const ref = cloudEnvRefForId(envId);
    const pushError = (cause: unknown) =>
      isCloudEnvRelayError(cause)
        ? cause
        : new CloudEnvRelayError({ operation: "push", ref, cause });
    const encrypted = yield* Effect.tryPromise({
      try: async () => encryptOpensslSaltedAsync(await input.archive(), key),
      catch: (cause) => new CloudEnvRelayError({ operation: "encrypt", ref, cause }),
    });
    yield* Effect.gen(function* () {
      // `hash-object -w` on a temp file writes the same blob as `--stdin`, which cannot carry
      // binary through the process runner; the working tree and index stay untouched either way.
      const blob = yield* Effect.scoped(
        Effect.gen(function* () {
          const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-cloud-env-" });
          const blobPath = path.join(dir, "env.enc");
          yield* fileSystem.writeFile(blobPath, encrypted);
          return yield* git(cwd, ["hash-object", "-w", blobPath]);
        }),
      );
      const tree = yield* git(cwd, ["mktree"], { stdin: `100644 blob ${blob}\tenv.enc\n` });
      const commit = yield* git(cwd, ["commit-tree", tree, "-m", "T3 Code cloud env delivery"], {
        env: IDENTITY_ENV,
      });
      yield* git(cwd, ["push", "origin", `${commit}:${ref}`], { env: IDENTITY_ENV });
    }).pipe(Effect.mapError(pushError));

    if (input.trackPending === false) {
      const expireOnly = Effect.gen(function* () {
        yield* Effect.sleep(Duration.millis(input.ttlMs));
        yield* deleteRef(cwd, ref).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Cloud env relay could not expire the context ref", {
              ref,
              cause: String(cause),
            }),
          ),
        );
      });
      yield* Effect.forkIn(expireOnly, relayScope);
      return { ref, envId, key };
    }

    const entry: PendingEnvDelivery = {
      ref,
      key,
      ...(threadId === undefined ? {} : { threadId }),
      deleteRef: deleteRef(cwd, ref),
      fiber: null,
    };
    pendingByRef.set(ref, entry);
    if (threadId !== undefined) pendingRefByThread.set(threadId, ref);
    const timer = Effect.gen(function* () {
      yield* Effect.sleep(Duration.millis(input.ttlMs));
      takePending(entry);
      yield* entry.deleteRef.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Cloud env relay could not expire the env ref", {
            ref,
            cause: String(cause),
          }),
        ),
      );
    });
    entry.fiber = yield* Effect.forkIn(timer, relayScope);
    return { ref, envId, key };
  });

  const deliver: CloudEnvRelay["Service"]["deliver"] = Effect.fn("CloudEnvRelay.deliver")(
    function* ({ cwd, threadId, enabled }) {
      if (enabled === false) return null;
      if (yield* optedOutInProjectFile(cwd)) return null;
      const files = yield* discover(cwd);
      if (files.length === 0) return null;
      const pushed = yield* pushEncrypted({
        cwd,
        archive: async () => createTarball(files),
        ttlMs: CLOUD_ENV_RELAY_TTL_MS,
        threadId,
      });
      return { ...pushed, files: files.map((file) => file.relativePath) };
    },
  );

  const deliverContext: CloudEnvRelay["Service"]["deliverContext"] = Effect.fn(
    "CloudEnvRelay.deliverContext",
  )(function* ({ cwd, files }) {
    const { ref, key } = yield* pushEncrypted({
      cwd,
      archive: () => gzipAsync(createTarball(files)),
      ttlMs: CLOUD_CONTEXT_RELAY_TTL_MS,
      trackPending: false,
    });
    return { ref, key };
  });

  const confirmDelivered: CloudEnvRelay["Service"]["confirmDelivered"] = (ref) =>
    confirmPendingEnvDelivery({ ref });

  return CloudEnvRelay.of({ discover, deliver, deliverContext, confirmDelivered });
});

export const layer: Layer.Layer<
  CloudEnvRelay,
  never,
  VcsProcess.VcsProcess | FileSystem.FileSystem | Path.Path
> = Layer.effect(CloudEnvRelay, make);
