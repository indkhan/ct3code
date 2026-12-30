import { ANTIGRAVITY_DEFAULT_MODEL, type ProviderOptionSelection } from "@t3tools/contracts/model";
import type {
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
} from "@t3tools/contracts/orchestrationV2";
import { AntigravitySettings } from "@t3tools/contracts/settings";
import {
  DEFAULT_TERMINAL_ID,
  TERMINAL_BRACKETED_PASTE_END,
  TERMINAL_BRACKETED_PASTE_START,
} from "@t3tools/contracts/terminal";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  makeProviderFailure,
  makeProviderFailureTurnItem,
} from "@t3tools/provider-core/server/failure";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import {
  mergeProviderInstanceEnvironment,
  withVendorCliInstallPath,
} from "@t3tools/provider-core/server/instanceEnvironment";
import type { ProviderAdapterDriverCreateInput } from "@t3tools/provider-core/server/adapterDriver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type XtermHeadless from "@xterm/headless";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Exit from "effect/Exit";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as NodeOS from "node:os";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as TerminalManager from "../../terminal/Manager.ts";
import { cloudEnvDecryptStepForRef } from "../../peer/handoff/CloudEnvRelay.ts";
import * as AntigravityInstallation from "../../provider/AntigravityInstallation.ts";
import {
  ANTIGRAVITY_CLOUD_DRIVER_KIND,
  ANTIGRAVITY_CLOUD_PARENT_DRIVER,
  AntigravityCloudProviderCapabilitiesV2,
  antigravityCloudWatches,
  cloudBranchAdvanced,
  gatherCloudBranchSummary,
  formatCloudBranchSummary,
  cloudReattachBaseline,
  isCloudReattachTurn,
  makeCloudRunGit,
  needsCloudCheckout,
  ownCloudTaskId,
  parseLsRemoteRefs,
  signalAntigravityCloudTurnComplete,
  stripAnsiCodes,
} from "./cloudShared.ts";
import {
  askCloudTrustQuestion,
  cloudPushedFilesFields,
  emitCloudPushBlocked,
  makeCloudToolItemEmitter,
  type PendingCloudQuestions,
} from "./cloudTurnItems.ts";

export {
  ANTIGRAVITY_CLOUD_DRIVER_KIND,
  ANTIGRAVITY_CLOUD_PARENT_DRIVER,
  AntigravityCloudProviderCapabilitiesV2,
  signalAntigravityCloudTurnComplete,
};

/**
 * The live `agy --remote-agent` TUI runs in the thread's default terminal session, so the
 * terminal drawer every client already opens shows it.
 */
export const ANTIGRAVITY_CLOUD_TERMINAL_ID = DEFAULT_TERMINAL_ID;

/** How often a running Antigravity remote turn asks origin whether its branch moved. */
const ANTIGRAVITY_CLOUD_POLL_MS = 15_000;

export class AntigravityCloudLaunchError extends Schema.TaggedError<AntigravityCloudLaunchError>()(
  "AntigravityCloudLaunchError",
  {
    message: Schema.String,
  },
) {}

const launchError = (message: string) => new AntigravityCloudLaunchError({ message });

const ANTIGRAVITY_CLI_EFFORT_VALUES = new Set(["none", "low", "medium", "high", "xhigh", "max"]);

export function resolveAntigravityCloudEffort(
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
): string | null {
  if (!options) return null;
  for (const option of options) {
    if (
      option.id !== "thought_level" &&
      option.id !== "effort" &&
      option.id !== "reasoningEffort"
    ) {
      continue;
    }
    const normalized = typeof option.value === "string" ? option.value.trim().toLowerCase() : "";
    if (ANTIGRAVITY_CLI_EFFORT_VALUES.has(normalized)) return normalized;
  }
  return null;
}

/** `agy --remote-agent` for a fresh remote conversation, or a resume of one by its id. */
export function buildAntigravityCloudLaunchArgs(input: {
  readonly taskId?: string | null | undefined;
  readonly logFile?: string | undefined;
  readonly project?: string | undefined;
  readonly model?: string | null | undefined;
  readonly effort?: string | null | undefined;
}): ReadonlyArray<string> {
  const taskId = input.taskId?.trim();
  const model = input.model?.trim();
  const effort = input.effort?.trim().toLowerCase();
  return [
    "--remote-agent",
    ...(!taskId && input.project?.trim() ? [`--project=${input.project.trim()}`] : []),
    ...(taskId ? [`--conversation=${taskId}`] : []),
    ...(!taskId && model && model !== ANTIGRAVITY_DEFAULT_MODEL ? [`--model=${model}`] : []),
    ...(!taskId && effort && ANTIGRAVITY_CLI_EFFORT_VALUES.has(effort)
      ? [`--effort=${effort}`]
      : []),
    ...(input.logFile ? [`--log-file=${input.logFile}`] : []),
  ];
}

const LOG_CONVERSATION_PATTERN =
  /(?:Created|Streaming) conversation ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/giu;
const LOG_RESUMED_CONVERSATION_PATTERN =
  /(?:Streaming|Forwarding user message to) conversation ([A-Za-z0-9][A-Za-z0-9_-]{2,})/giu;
const LOG_CREATED_CONVERSATION_PATTERN = /Created conversation ([A-Za-z0-9][A-Za-z0-9_-]{2,})/giu;
const LOG_WARMING_CONVERSATION_PATTERN =
  /Warming up the remote environment of conversation "([^"]*)"/giu;

/** The TUI never prints its conversation id; agy's own log names it once the session starts. */
export function parseAntigravityLogConversationId(log: string): string | null {
  let last: string | null = null;
  for (const match of log.matchAll(LOG_CONVERSATION_PATTERN)) last = match[1] ?? last;
  return last;
}

/**
 * Whether an `agy --remote-agent --conversation=<expectedTaskId>` log shows the requested
 * conversation streaming, a silent fallback to an empty/different conversation, or startup
 * still in progress.
 */
export function parseAntigravityLogResumeStatus(
  log: string,
  expectedTaskId: string,
): "resumed" | "lost" | "pending" {
  const expected = expectedTaskId.trim().toLowerCase();
  if (expected.length === 0) return "pending";
  let sawExpected = false;
  let sawLost = false;
  for (const match of log.matchAll(LOG_RESUMED_CONVERSATION_PATTERN)) {
    const id = match[1]?.trim().toLowerCase();
    if (!id) continue;
    if (id === expected) sawExpected = true;
    else sawLost = true;
  }
  for (const match of log.matchAll(LOG_CREATED_CONVERSATION_PATTERN)) {
    const id = match[1]?.trim().toLowerCase();
    if (id && id !== expected) sawLost = true;
  }
  for (const match of log.matchAll(LOG_WARMING_CONVERSATION_PATTERN)) {
    const id = match[1]?.trim().toLowerCase() ?? "";
    if (id === expected) sawExpected = true;
    else sawLost = true;
  }
  if (sawExpected) return "resumed";
  if (sawLost || /Starting new conversation|conversation not found/iu.test(log)) return "lost";
  return "pending";
}

const SHELL_SAFE_PATTERN = /^[A-Za-z0-9_\-./:=\\]+$/;

/** Quotes one shell word for the managed terminal's shell (PowerShell on Windows, POSIX elsewhere). */
export function shellQuoteArg(value: string, platform: NodeJS.Platform): string {
  if (value.length > 0 && SHELL_SAFE_PATTERN.test(value)) return value;
  return platform === "win32"
    ? `'${value.replaceAll("'", "''")}'`
    : `'${value.replaceAll("'", `'\\''`)}'`;
}

export function buildAntigravityCloudLaunchCommand(
  binaryPath: string,
  args: ReadonlyArray<string>,
  platform: NodeJS.Platform,
): string {
  const executable = shellQuoteArg(binaryPath, platform);
  const command = [executable, ...args.map((word) => shellQuoteArg(word, platform))].join(" ");
  // PowerShell prints a quoted path instead of running it unless it is called with `&`.
  return platform === "win32" && executable !== binaryPath ? `& ${command}` : command;
}

/**
 * Antigravity remote starts in an empty home with no repository, so the opening message clones
 * the fork first, then checks out the branch CT3 Code pushed.
 */
export function antigravityCloudOpeningPreamble(
  branch: string,
  envStep?: string | null,
  remoteUrl?: string | null,
  project?: string,
): string {
  const repoName = remoteUrl ? remoteRepoNameFromUrl(remoteUrl) : null;
  return [
    "CT3 Code started this session in Antigravity remote.",
    project?.trim() && repoName
      ? `Use the connected ${repoName} repository in this remote project. Run git fetch origin ${branch} && git checkout -b ${branch} FETCH_HEAD. If it is not connected, report the error and stop.`
      : remoteUrl && repoName
        ? `Before doing anything else, run: git clone ${remoteUrl} && cd ${repoName} && git fetch origin ${branch} && git checkout -b ${branch} FETCH_HEAD`
        : `Before doing anything else, clone this repository first (Antigravity remote starts with no repository), then run: git fetch origin ${branch} && git checkout -b ${branch} FETCH_HEAD`,
    ...(envStep ? [envStep] : []),
    `When you are done, commit your changes and push them to ${branch} on origin.`,
    "",
    "Your task:",
    "",
  ].join("\n");
}

/** The folder `git clone <url>` creates, for https, ssh and scp-like remote URLs. */
export function remoteRepoNameFromUrl(remoteUrl: string): string | null {
  const trimmed = remoteUrl
    .trim()
    .replace(/\/+$/u, "")
    .replace(/\.git$/u, "");
  const lastSlash = trimmed.lastIndexOf("/");
  const lastColon = trimmed.lastIndexOf(":");
  const name = trimmed.slice(Math.max(lastSlash, lastColon) + 1);
  return name.length > 0 && name !== trimmed ? name : null;
}

// A terminal redraw can wrap a UUID in the middle of the echoed launch command.
const partialConversationId = (id: string) =>
  /^[0-9a-f]{8}-[0-9a-f-]*$/iu.test(id) && id.length < 36;
const CONVERSATION_ID_PATTERNS = [
  /--conversation=([A-Za-z0-9][A-Za-z0-9_-]{2,})/u,
  /conversation(?:\s*id)?\s*[:=]\s*([A-Za-z0-9][A-Za-z0-9_-]{2,})/iu,
];

/** Reads the remote conversation id when the TUI prints one; absent ids stay a live-only session. */
export function parseAntigravityConversationId(output: string): string | null {
  const text = stripAnsiCodes(output);
  for (const pattern of CONVERSATION_ID_PATTERNS) {
    const match = pattern.exec(text);
    const id = match?.[1];
    if (id && !partialConversationId(id)) return id;
  }
  return null;
}

/** Footer text the remote TUI shows while its prompt accepts input. */
const ANTIGRAVITY_CLOUD_READY_MARKERS = ["? for shortcuts", "esc to cancel"] as const;

const TRUST_PROMPT_PATTERN = /Do you trust the contents of this project\?/iu;
const TRUST_YES_SELECTED_PATTERN = />\s*Yes, I trust this folder/iu;

const FIRST_RUN_PATTERN = /data sharing|terms of service|choose (?:a |your )?theme/iu;

export function antigravityCloudOutputReady(outputTail: string): boolean {
  const text = stripAnsiCodes(outputTail).toLowerCase();
  return ANTIGRAVITY_CLOUD_READY_MARKERS.some((marker) => text.includes(marker));
}

/** An escape in the text would end the bracketed paste early. */
function terminalPrompt(text: string, submit = "\r"): string {
  return `${TERMINAL_BRACKETED_PASTE_START}${text.replaceAll("\u001b", "")}${TERMINAL_BRACKETED_PASTE_END}${submit}`;
}

const ANTIGRAVITY_IDLE_FOOTER = "? for shortcuts";
const ANTIGRAVITY_BUSY_FOOTER = "esc to cancel";
const TASK_COUNTER_PATTERN = /\b\d+\s+(?:background\s+|running\s+)?tasks?\b/iu;

/**
 * Whether the remote TUI is back at its prompt: the footer last read "? for shortcuts" rather
 * than "esc to cancel", and shows no counter of tasks still running.
 */
export function antigravityCloudTurnIdle(output: string): boolean {
  const text = stripAnsiCodes(output).toLowerCase();
  const idleAt = text.lastIndexOf(ANTIGRAVITY_IDLE_FOOTER);
  if (idleAt === -1 || idleAt < text.lastIndexOf(ANTIGRAVITY_BUSY_FOOTER)) return false;
  const lineStart = text.lastIndexOf("\n", idleAt) + 1;
  const lineEnd = text.indexOf("\n", idleAt);
  return !TASK_COUNTER_PATTERN.test(text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd));
}

/** Whether the footer ever showed "esc to cancel" in this output: a response was generated. */
export function antigravityCloudTurnWorked(output: string): boolean {
  return stripAnsiCodes(output).toLowerCase().includes(ANTIGRAVITY_BUSY_FOOTER);
}

const PROMPT_PREFIX_PATTERN = /^[\s│┃|]*(?:[>❯›]\s*)?/u;
const BORDER_ONLY_PATTERN = /^[\s─━═│┃┌┐└┘├┤┬┴┼╭╮╰╯▀▄█▌▐░▒▓|+\-_=>❯›]*$/u;
const SPINNER_LINE_PATTERN = /^\s*[\u2800-\u28FF✻✽✢✶]\s/u;
const THINKING_LINE_PATTERN =
  /^\s*[○▸]?\s*(?:thought for\b|thought process\b|thinking\b|generating\b|working\b|cogitating\b|esc to (?:cancel|dismiss))/iu;
const STATUS_LINE_PATTERN =
  /\?\s*for shortcuts|esc to cancel|\bremote\s*·|^\s*\(?\d+(?:\.\d+)?s\b.*\btokens?\b|^\s*\[?pasted text/iu;
// A bulleted tool line reads like "Ran git status" or "Bash(git status)"; prose that starts with
// the same verb ends in punctuation.
const TOOL_VERB_PATTERN =
  /^\s*[●•⏺◆▸]\s*(?:Ran|Read|Edited|Wrote|Created|Searched|Listed|Fetched|Deleted|Updated|Running|Reading|Editing|Writing|Searching|Listing|Fetching|Executing|Calling)\b/u;
// agy 1.6 draws each tool call as "● Ran (git status) (ctrl+o to expand)".
const AGY_TOOL_LINE_PATTERN = /^\s*[●○]\s+\S.*(?:\(ctrl\+o to expand\)|\.\.\.\)|\))\s*$/u;
const TOOL_FUNCTION_PATTERN = /^\s*[●•⏺◆▸]?\s*[A-Z][A-Za-z_]*\(.*\)\s*$/u;
const TOOL_OUTPUT_PATTERN = /^\s*[⎿└├│↳]\s|^\s{3,}\S/u;
const BULLET_PATTERN = /^\s*[●•⏺◆]\s+/u;

function promptSnippet(prompt: string): string {
  const first = prompt
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return (first ?? "").slice(0, 40).toLowerCase();
}

/**
 * The agent's answer to the latest turn, read from the remote TUI's ANSI-stripped output: the text
 * after the echoed prompt, without tool-call lines, thinking and spinner chrome, or the footer.
 * A redrawn screen repeats earlier lines, so the last echo of the prompt starts the answer.
 */
export function extractAntigravityCloudReply(input: {
  readonly output: string;
  readonly prompt: string;
}): string {
  const lines = stripAnsiCodes(input.output)
    .split(/\r?\n/u)
    .map((line) => line.trimEnd());
  let end = lines.length;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const lower = (lines[index] ?? "").toLowerCase();
    if (lower.includes(ANTIGRAVITY_IDLE_FOOTER) || lower.includes(ANTIGRAVITY_BUSY_FOOTER)) {
      end = index;
      break;
    }
  }
  const snippet = promptSnippet(input.prompt);
  let start = -1;
  for (let index = end - 1; index >= 0; index -= 1) {
    const line = lines[index] ?? "";
    const echoed = line.replace(PROMPT_PREFIX_PATTERN, "").trim().toLowerCase();
    if ((snippet.length > 0 && echoed.startsWith(snippet)) || echoed.startsWith("[pasted text")) {
      start = index;
      break;
    }
  }
  if (
    start === -1 &&
    lines.some((line) => /Antigravity CLI \d|Introducing Gemini|esc to dismiss/iu.test(line))
  )
    return "";
  const kept: Array<string> = [];
  let inToolOutput = false;
  let previous: string | undefined;
  for (const raw of lines.slice(start + 1, end)) {
    const boxed = raw.replace(/^\s*[│┃]\s?/u, "").replace(/\s?[│┃]\s*$/u, "");
    if (boxed.trim().length === 0 || BORDER_ONLY_PATTERN.test(boxed)) {
      inToolOutput = false;
      kept.push("");
      continue;
    }
    if (
      SPINNER_LINE_PATTERN.test(boxed) ||
      THINKING_LINE_PATTERN.test(boxed) ||
      STATUS_LINE_PATTERN.test(boxed)
    ) {
      continue;
    }
    if (
      (TOOL_VERB_PATTERN.test(boxed) && !/[.!?:]\s*$/u.test(boxed)) ||
      TOOL_FUNCTION_PATTERN.test(boxed) ||
      AGY_TOOL_LINE_PATTERN.test(boxed)
    ) {
      inToolOutput = true;
      // Narration before a tool call is progress; the reply is what follows the last call.
      kept.length = 0;
      continue;
    }
    if (inToolOutput && TOOL_OUTPUT_PATTERN.test(boxed)) continue;
    inToolOutput = false;
    // With no prompt found, an echoed input line is dropped rather than read as the answer.
    if (start === -1 && /^\s*[>❯›]\s+\S/u.test(boxed)) continue;
    // agy indents message bodies by two columns; left in, they read as Markdown code or headings.
    const text = boxed
      .replace(/^\s*•\s+/u, "- ")
      .replace(BULLET_PATTERN, "")
      .replace(/^ {1,2}(?=\S)/u, "");
    // Without a prompt echo the whole buffer is read, and redraws repeat lines back to back.
    if (start === -1 && text === previous) continue;
    previous = text;
    kept.push(text);
  }
  return kept
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

type CloudWatchOutcome = "completed" | "interrupted" | "idle";

const activeCloudWatches = antigravityCloudWatches.active;

interface AntigravityTerminalSession {
  readonly threadId: string;
  readonly terminalId: string;
  /** Whether an `agy --remote-agent` TUI is believed to be running in the terminal. */
  alive: boolean;
  /** ANSI-stripped output since the current launch, capped. */
  outputTail: string;
  /** ANSI-stripped output since the current turn's prompt was sent, capped. */
  turnOutput: string;
  /** Incremental busy-footer flag updated per output chunk to avoid rescanning 131 KB per poll. */
  sawBusyInTurn: boolean;
  outputSequence: number;
  /** The TUI redraws in place, so its text is read from an emulated screen, not the raw stream. */
  readonly screen: XtermHeadless.Terminal;
  /** agy's log for the current launch, where the conversation id appears. */
  logFile: string | null;
  taskId: string | null;
}

const ANTIGRAVITY_TERMINAL_COLS = 120;
const ANTIGRAVITY_TERMINAL_ROWS = 30;
const ANTIGRAVITY_TERMINAL_SCROLLBACK = 1_500;

let cachedXtermTerminal: (typeof XtermHeadless)["Terminal"] | undefined;

const loadAntigravityScreen = Effect.fnUntraced(function* () {
  const Terminal =
    cachedXtermTerminal ??
    (cachedXtermTerminal = yield* Effect.promise(async () => {
      const mod = (await import("@xterm/headless")) as unknown as {
        readonly Terminal?: (typeof XtermHeadless)["Terminal"];
        readonly default?: { readonly Terminal?: (typeof XtermHeadless)["Terminal"] };
      };
      const ctor = mod.default?.Terminal ?? mod.Terminal;
      if (ctor === undefined) throw new Error("@xterm/headless Terminal export not found");
      return ctor;
    }));
  return new Terminal({
    cols: ANTIGRAVITY_TERMINAL_COLS,
    rows: ANTIGRAVITY_TERMINAL_ROWS,
    scrollback: ANTIGRAVITY_TERMINAL_SCROLLBACK,
    allowProposedApi: true,
  });
});

/** Rendered screen text: the whole buffer, or only the visible rows. */
export function antigravityScreenText(
  screen: XtermHeadless.Terminal,
  viewportOnly = false,
): string {
  const buffer = screen.buffer.active;
  const lines: Array<string> = [];
  for (let index = viewportOnly ? buffer.viewportY : 0; index < buffer.length; index += 1) {
    const line = buffer.getLine(index);
    const text = line?.translateToString(true) ?? "";
    const previous = lines.at(-1);
    // agy wraps long lines itself, indenting the rest; a near-full row continues on the next.
    if (
      previous !== undefined &&
      text.trim().length > 0 &&
      (line?.isWrapped === true ||
        (previous.length >= screen.cols - 12 &&
          /^\s/u.test(text) &&
          !BORDER_ONLY_PATTERN.test(previous)))
    ) {
      lines[lines.length - 1] = `${previous.trimEnd()} ${text.trim()}`;
    } else {
      lines.push(text);
    }
  }
  return lines.join("\n");
}

const flushScreen = (screen: XtermHeadless.Terminal) =>
  Effect.callback<void>((resume) => {
    screen.write("", () => resume(Effect.void));
  });

const antigravityRunning = (
  terminals: TerminalManager.TerminalManager["Service"],
  session: AntigravityTerminalSession,
) =>
  terminals.listMetadata.pipe(
    Effect.map((summaries) =>
      summaries.some(
        (summary) =>
          summary.threadId === session.threadId &&
          summary.terminalId === session.terminalId &&
          summary.hasRunningSubprocess &&
          /agy|antigravity/iu.test(summary.label),
      ),
    ),
    Effect.orElseSucceed(() => false),
  );

const terminalRunning = (
  terminals: TerminalManager.TerminalManager["Service"],
  session: AntigravityTerminalSession,
) =>
  terminals.listMetadata.pipe(
    Effect.map((summaries) =>
      summaries.some(
        (summary) =>
          summary.threadId === session.threadId &&
          summary.terminalId === session.terminalId &&
          summary.status === "running",
      ),
    ),
    Effect.orElseSucceed(() => false),
  );

const antigravityLiveInTerminal = Effect.fnUntraced(function* (
  terminals: TerminalManager.TerminalManager["Service"],
  session: AntigravityTerminalSession,
) {
  if (yield* antigravityRunning(terminals, session)) return true;
  if (!session.alive) return false;
  yield* flushScreen(session.screen);
  if (
    session.screen.buffer.active.type !== "alternate" ||
    !antigravityCloudOutputReady(antigravityScreenText(session.screen, true))
  ) {
    return false;
  }
  return yield* terminalRunning(terminals, session);
});

/** The terminal samples its processes every few seconds, so agy can be ready before it is listed. */
const waitForAntigravityRunning = Effect.fnUntraced(function* (
  terminals: TerminalManager.TerminalManager["Service"],
  session: AntigravityTerminalSession,
) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (yield* antigravityLiveInTerminal(terminals, session)) return true;
    yield* Effect.sleep(Duration.millis(250));
  }
  return false;
});

interface ActiveAntigravityCloudTurn {
  turnBaseSha?: string | undefined;
  resultSha?: string | undefined;
  readonly turnInput: ProviderAdapter.ProviderAdapterTurnInput;
  readonly providerTurn: OrchestrationV2ProviderTurn;
  interrupted: boolean;
  terminalEmitted: boolean;
  promptSent: boolean;
  nextItemOrdinal: number;
}

const noRefs: ReadonlyMap<string, string> = new Map();

export type AntigravityCloudAdapterV2DriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | IdAllocator.IdAllocatorV2
  | Path.Path
  | FileSystem.FileSystem;

export interface AntigravityCloudAdapterV2Options {
  /** Branch-watch poll cadence; the production default is 15 seconds. */
  readonly pollIntervalMs?: number;
  /** How long a fresh launch waits for the remote TUI prompt before failing the turn. */
  readonly readyTimeoutMs?: number;
  /** Quiet-output window that also counts as ready when no footer marker was read. */
  readonly readyQuietMs?: number;
  /** Pause before typing a follow-up into an already-live TUI. */
  readonly livePromptDelayMs?: number;
  /** How often a running turn checks whether the TUI is back at its prompt. */
  readonly idlePollMs?: number;
  /** Output must stay quiet this long before an idle footer ends the turn. */
  readonly idleQuietMs?: number;
  /** Earliest an idle footer can end a turn after its prompt was sent. */
  readonly idleMinMs?: number;
  /** How long a turn that never showed "esc to cancel" waits before an idle footer ends it. */
  readonly idleGraceMs?: number;
  /** How long a `--conversation` launch waits for agy's log to confirm or drop the resume. */
  readonly resumeVerifyTimeoutMs?: number;
}

export const createAntigravityCloudAdapterV2 = Effect.fn("AntigravityCloudAdapterV2.create")(
  function* (
    input: ProviderAdapterDriverCreateInput<AntigravitySettings>,
    options?: AntigravityCloudAdapterV2Options,
  ) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const path = yield* Path.Path;
    const fileSystem = yield* FileSystem.FileSystem;
    // Optional so driver construction never needs the terminal or installation layers; only a
    // cloud turn does, and it fails with launch guidance where they are absent.
    const terminalService = Option.getOrUndefined(
      yield* Effect.serviceOption(TerminalManager.TerminalManager),
    );
    const terminalHandle = yield* TerminalManager.TerminalManagerHandle;
    const installation = Option.getOrUndefined(
      yield* Effect.serviceOption(AntigravityInstallation.AntigravityInstallation),
    );
    const hostEnvironment = yield* HostProcess.Environment;
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const platform = yield* HostProcess.Platform;
    const pollIntervalMs = options?.pollIntervalMs ?? ANTIGRAVITY_CLOUD_POLL_MS;
    const readyTimeoutMs = options?.readyTimeoutMs ?? 120_000;
    const readyQuietMs = options?.readyQuietMs ?? 2_500;
    const livePromptDelayMs = options?.livePromptDelayMs ?? 400;
    const idlePollMs = options?.idlePollMs ?? 1_000;
    const idleQuietMs = options?.idleQuietMs ?? 3_000;
    const idleMinMs = options?.idleMinMs ?? 5_000;
    const idleGraceMs = options?.idleGraceMs ?? 20_000;
    const resumeVerifyTimeoutMs = options?.resumeVerifyTimeoutMs ?? 16_000;
    const processEnvironment = yield* withVendorCliInstallPath(
      yield* mergeProviderInstanceEnvironment(input.environment, hostEnvironment),
    );
    const configuredBinary = expandHomePath(input.config.binaryPath.trim(), homeDirectory);
    const geminiFallbackBinary =
      platform === "win32" ? path.join(homeDirectory, ".gemini", "bin", "agy.exe") : null;
    // Resolved lazily at the first turn: probing the PATH CLI can spawn slow first-run work,
    // which must not happen while providers are merely being constructed.
    let resolvedBinaryPath: string | null = configuredBinary.length > 0 ? configuredBinary : null;
    const resolveBinaryPath = Effect.fnUntraced(function* () {
      if (resolvedBinaryPath !== null) return resolvedBinaryPath;
      if (installation !== undefined) {
        const resolved = yield* installation
          .resolve(undefined, processEnvironment)
          .pipe(Effect.option);
        if (Option.isSome(resolved)) {
          resolvedBinaryPath = resolved.value.executablePath;
          return resolvedBinaryPath;
        }
      }
      if (
        geminiFallbackBinary !== null &&
        (yield* fileSystem.exists(geminiFallbackBinary).pipe(Effect.orElseSucceed(() => false)))
      ) {
        resolvedBinaryPath = geminiFallbackBinary;
        return resolvedBinaryPath;
      }
      resolvedBinaryPath = geminiFallbackBinary ?? "agy";
      return resolvedBinaryPath;
    });

    const protocolError = (detail: string) =>
      new ProviderAdapter.ProviderAdapterProtocolError({
        driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
        detail,
      });

    return ProviderAdapter.ProviderAdapter.of({
      instanceId: input.instanceId,
      driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
      getCapabilities: Effect.fn("AntigravityCloudAdapterV2.getCapabilities")(function () {
        return Effect.succeed(AntigravityCloudProviderCapabilitiesV2);
      }),
      planSelectionTransition: Effect.fn("AntigravityCloudAdapterV2.planSelectionTransition")(
        function () {
          return Effect.succeed(turnScopedSelectionTransition());
        },
      ),
      openSession: Effect.fn("AntigravityCloudAdapterV2.openSession")(function* (sessionInput) {
        const scope = yield* Effect.scope;
        const now = yield* DateTime.now;
        const cwd = sessionInput.runtimePolicy.cwd ?? process.cwd();
        const sessionEntity: OrchestrationV2ProviderSession = {
          id: sessionInput.providerSessionId,
          driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
          providerInstanceId: input.instanceId,
          status: "ready",
          cwd,
          model: sessionInput.modelSelection.model,
          capabilities: AntigravityCloudProviderCapabilitiesV2,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        };
        const events = yield* Queue.unbounded<
          ProviderAdapter.ProviderAdapterEvent,
          ProviderAdapter.ProviderAdapterError | Cause.Done
        >();
        yield* Effect.addFinalizer(() => Queue.shutdown(events));
        const providerThreads = new Map<string, OrchestrationV2ProviderThread>();
        const terminals = terminalService ?? terminalHandle.current;
        const activeTurns = new Map<string, ActiveAntigravityCloudTurn>();
        const pendingQuestions: PendingCloudQuestions = new Map();
        const terminalSessions = new Map<string, AntigravityTerminalSession>();
        const terminalSessionKey = (threadId: string, terminalId: string) =>
          `${threadId}\u0000${terminalId}`;
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            const logFiles: Array<string> = [];
            for (const session of terminalSessions.values()) {
              session.screen.dispose();
              session.outputTail = "";
              session.turnOutput = "";
              if (session.logFile !== null) logFiles.push(session.logFile);
            }
            terminalSessions.clear();
            for (const logFile of logFiles) {
              yield* fileSystem.remove(logFile).pipe(Effect.ignore);
            }
          }),
        );

        if (terminals !== undefined) {
          const stop = yield* terminals.subscribe((event) =>
            Effect.sync(() => {
              if (event.terminalId !== ANTIGRAVITY_CLOUD_TERMINAL_ID) return;
              const session = terminalSessions.get(
                terminalSessionKey(event.threadId, event.terminalId),
              );
              if (session === undefined) return;
              if (event.type === "output") {
                session.screen.write(event.data);
                const text = stripAnsiCodes(event.data);
                session.outputTail = (session.outputTail + text).slice(-65_536);
                session.turnOutput = (session.turnOutput + text).slice(-131_072);
                if (
                  !session.sawBusyInTurn &&
                  text.toLowerCase().includes(ANTIGRAVITY_BUSY_FOOTER)
                ) {
                  session.sawBusyInTurn = true;
                }
                session.outputSequence += 1;
              } else if (
                event.type === "exited" ||
                event.type === "closed" ||
                event.type === "error"
              ) {
                session.alive = false;
                session.outputTail = "";
                session.turnOutput = "";
              }
            }),
          );
          yield* Effect.addFinalizer(() => Effect.sync(stop));
        }

        const emit = (event: ProviderAdapter.ProviderAdapterEvent) =>
          Queue.offer(events, event).pipe(Effect.asVoid);

        const providerRef = (nativeId: string, strength: "strong" | "weak") => ({
          driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
          nativeId,
          strength,
        });

        const emitProviderThread = Effect.fnUntraced(function* (
          providerThread: OrchestrationV2ProviderThread,
        ) {
          providerThreads.set(providerThread.id, providerThread);
          yield* emit({
            type: "provider_thread.updated",
            driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
            providerThread,
          });
        });

        const emitProviderCloudState = Effect.fnUntraced(function* (
          turn: ActiveAntigravityCloudTurn,
          update: {
            readonly taskId: string | null;
            readonly status: "running" | "completed" | "failed" | "disconnected";
          },
        ) {
          const { turnInput } = turn;
          const current = turnInput.appThread.providerCloud;
          yield* emit({
            type: "app_thread.created",
            driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
            appThread: {
              ...turnInput.appThread,
              providerCloud: {
                ...current,
                runId: turnInput.runId,
                ...(turn.turnBaseSha ? { turnBaseSha: turn.turnBaseSha } : {}),
                ...(turn.resultSha ? { resultSha: turn.resultSha } : {}),
                providerDriver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
                branch: current?.branch ?? null,
                remoteUrl: current?.remoteUrl ?? null,
                taskId: update.taskId,
                status: update.status,
              },
            },
          });
        });

        const ensureThread: ProviderAdapter.ProviderAdapterSessionRuntime["ensureThread"] =
          Effect.fn("AntigravityCloudAdapterV2.ensureThread")(function* (ensureInput) {
            if (ensureInput.existingProviderThread !== undefined) {
              const existing = {
                ...ensureInput.existingProviderThread,
                providerSessionId: sessionInput.providerSessionId,
              };
              providerThreads.set(existing.id, existing);
              return existing;
            }
            const createdAt = yield* DateTime.now;
            const nativeId =
              sessionInput.initialNativeThreadId ?? `pending:${ensureInput.threadId}`;
            const providerThread: OrchestrationV2ProviderThread = {
              id: idAllocator.derive.providerThread({
                driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
                nativeThreadId: nativeId,
                providerInstanceId: input.instanceId,
              }),
              driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
              providerInstanceId: input.instanceId,
              providerSessionId: sessionInput.providerSessionId,
              appThreadId: ensureInput.threadId,
              ownerNodeId: null,
              nativeThreadRef: sessionInput.initialNativeThreadId
                ? providerRef(sessionInput.initialNativeThreadId, "weak")
                : null,
              nativeConversationHeadRef: null,
              status: sessionInput.initialNativeThreadId ? "idle" : "not_loaded",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt,
              updatedAt: createdAt,
            };
            providerThreads.set(providerThread.id, providerThread);
            return providerThread;
          });

        const runGitSafe = makeCloudRunGit(spawner, processEnvironment);

        const lsRemoteRefs = Effect.fnUntraced(function* (gitCwd: string, branch: string) {
          const result = yield* runGitSafe(gitCwd, [
            "ls-remote",
            "origin",
            `refs/heads/${branch}`,
          ]).pipe(Effect.orElseSucceed(() => ({ exitCode: -1, stdout: "" })));
          return result.exitCode === 0
            ? parseLsRemoteRefs(result.stdout)
            : new Map<string, string>();
        });

        const finishTurn = Effect.fnUntraced(function* (
          turn: ActiveAntigravityCloudTurn,
          outcome:
            | { readonly status: "completed" }
            | { readonly status: "interrupted" }
            | { readonly status: "failed"; readonly message: string },
        ) {
          if (turn.terminalEmitted) return;
          turn.terminalEmitted = true;
          antigravityCloudWatches.clearPending(turn.turnInput.threadId);
          activeTurns.delete(turn.providerTurn.id);
          const completedAt = yield* DateTime.now;
          const turnInput = turn.turnInput;
          const known = providerThreads.get(turnInput.providerThread.id);
          const terminalSession = terminalSessions.get(
            terminalSessionKey(turnInput.threadId, ANTIGRAVITY_CLOUD_TERMINAL_ID),
          );
          const taskId =
            terminalSession?.taskId ??
            known?.nativeThreadRef?.nativeId ??
            ownCloudTaskId(turnInput.appThread, ANTIGRAVITY_CLOUD_DRIVER_KIND) ??
            null;
          if (outcome.status === "failed") {
            const failure = makeProviderFailure({
              message: outcome.message,
              class: "unknown",
              retryable: true,
            });
            const failureItemOrdinal = turn.nextItemOrdinal++;
            yield* emit({
              type: "turn_item.updated",
              driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
              turnItem: makeProviderFailureTurnItem({
                driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
                threadId: turnInput.threadId,
                runId: turnInput.runId,
                nodeId: turnInput.rootNodeId,
                providerThreadId: turnInput.providerThread.id,
                providerTurnId: turn.providerTurn.id,
                itemOrdinal: failureItemOrdinal,
                failure,
                occurredAt: completedAt,
              }),
            });
            yield* emit({
              type: "provider_turn.updated",
              driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
              threadId: turnInput.threadId,
              providerTurn: { ...turn.providerTurn, status: "failed", completedAt },
            });
            yield* emitProviderCloudState(turn, { taskId, status: "failed" });
            yield* emit({
              type: "turn.terminal",
              driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
              providerThreadId: turnInput.providerThread.id,
              providerTurnId: turn.providerTurn.id,
              runOrdinal: turnInput.runOrdinal,
              failureItemOrdinal,
              status: "failed",
              failure,
              threadDisposition: "reusable",
            });
            return;
          }
          yield* emit({
            type: "provider_turn.updated",
            driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
            threadId: turnInput.threadId,
            providerTurn: {
              ...turn.providerTurn,
              status: outcome.status === "interrupted" ? "interrupted" : "completed",
              completedAt,
            },
          });
          yield* emitProviderCloudState(turn, {
            taskId,
            status: outcome.status === "interrupted" ? "disconnected" : "completed",
          });
          if (known !== undefined) {
            yield* emitProviderThread({ ...known, status: "idle", updatedAt: completedAt });
          }
          yield* emit({
            type: "turn.terminal",
            driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
            providerThreadId: turnInput.providerThread.id,
            providerTurnId: turn.providerTurn.id,
            runOrdinal: turnInput.runOrdinal,
            status: outcome.status === "interrupted" ? "interrupted" : "completed",
            failure: null,
            threadDisposition: "reusable",
          });
        });

        const startTurn: ProviderAdapter.ProviderAdapterSessionRuntime["startTurn"] = Effect.fn(
          "AntigravityCloudAdapterV2.startTurn",
        )(function* (turnInput) {
          const startedAt = yield* DateTime.now;
          const reattach = isCloudReattachTurn(turnInput.appThread, turnInput.runId);
          const cloudState = turnInput.appThread.providerCloud;
          const turnBaseSha =
            (reattach ? cloudState?.turnBaseSha : undefined) ??
            cloudState?.resultSha ??
            cloudState?.snapshotSha;
          const nativeTurnId = `cloud:${turnInput.runId}`;
          const providerTurn: OrchestrationV2ProviderTurn = {
            id: idAllocator.derive.providerTurn({
              driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
              nativeTurnId,
            }),
            providerThreadId: turnInput.providerThread.id,
            nodeId: turnInput.rootNodeId,
            runAttemptId: turnInput.attemptId,
            nativeTurnRef: providerRef(nativeTurnId, "weak"),
            ordinal: turnInput.providerTurnOrdinal,
            status: "running",
            startedAt,
            completedAt: null,
            model: turnInput.modelSelection.model,
          };
          const turn: ActiveAntigravityCloudTurn = {
            turnBaseSha,
            turnInput,
            providerTurn,
            interrupted: false,
            terminalEmitted: false,
            promptSent: false,
            // A restart's second pass over this turn must not reuse the first pass's item positions.
            nextItemOrdinal: Math.max(1, turnInput.providerTurnOrdinal) * 100 + (reattach ? 51 : 1),
          };
          activeTurns.set(providerTurn.id, turn);
          yield* emit({
            type: "provider_turn.updated",
            driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
            threadId: turnInput.threadId,
            providerTurn,
          });
          yield* emitProviderThread({
            ...turnInput.providerThread,
            providerSessionId: sessionInput.providerSessionId,
            status: "active",
            updatedAt: startedAt,
          });

          const messagePrompt =
            turnInput.message.text.trim().length > 0
              ? turnInput.message.text
              : "Continue where you left off.";
          const turnCwd = turnInput.runtimePolicy.cwd ?? cwd;
          const branch = turnInput.appThread.providerCloud?.branch ?? null;
          const turnScope = yield* Scope.fork(scope, "sequential");

          const emitAssistantNote = Effect.fnUntraced(function* (text: string, kind = "status") {
            const at = yield* DateTime.now;
            const nativeItemId = `${providerTurn.id}:${kind}:${turn.nextItemOrdinal}`;
            const ordinal = turn.nextItemOrdinal++;
            const nodeId = idAllocator.derive.nodeFromProviderItem({
              driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
              nativeItemId,
            });
            const messageId = idAllocator.derive.messageFromProviderItem({
              driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
              nativeItemId,
            });
            yield* emit({
              type: "node.updated",
              driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
              node: {
                id: nodeId,
                threadId: turnInput.threadId,
                runId: turnInput.runId,
                parentNodeId: turnInput.rootNodeId,
                rootNodeId: turnInput.rootNodeId,
                kind: "assistant_message",
                status: "completed",
                countsForRun: false,
                providerThreadId: turnInput.providerThread.id,
                providerTurnId: providerTurn.id,
                nativeItemRef: providerRef(nativeItemId, "strong"),
                runtimeRequestId: null,
                checkpointScopeId: null,
                startedAt: at,
                completedAt: at,
              },
            });
            yield* emit({
              type: "turn_item.updated",
              driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
              turnItem: {
                id: idAllocator.derive.turnItemFromProviderItem({
                  driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
                  nativeItemId,
                }),
                threadId: turnInput.threadId,
                runId: turnInput.runId,
                nodeId,
                providerThreadId: turnInput.providerThread.id,
                providerTurnId: providerTurn.id,
                nativeItemRef: providerRef(nativeItemId, "strong"),
                parentItemId: null,
                ordinal,
                status: "completed",
                title: null,
                startedAt: at,
                completedAt: at,
                updatedAt: at,
                type: "assistant_message",
                messageId,
                text,
                streaming: false,
              },
            });
            yield* emit({
              type: "message.updated",
              driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
              message: {
                id: messageId,
                threadId: turnInput.threadId,
                runId: turnInput.runId,
                nodeId,
                role: "assistant",
                text,
                attachments: [],
                streaming: false,
                createdBy: "agent",
                creationSource: "provider",
                createdAt: at,
                updatedAt: at,
              },
            });
          });

          const statusText = [
            "Antigravity remote is working on this turn in the live terminal.",
            "",
            "Open the live terminal to watch the remote agent or take over; Escape there stops its current response. Follow-up messages go to the same live terminal.",
            "",
            `When the terminal returns to its prompt, CT3 Code posts the agent's reply here and finishes the turn. It also watches ${branch ?? "origin"} for a pushed result; choose Refresh / Mark done to finish sooner.`,
          ].join("\n");

          const reattachText = [
            "CT3 Code restarted and reopened the Antigravity remote conversation in the live terminal. The remote agent kept running without it.",
            "",
            `When the terminal returns to its prompt, CT3 Code posts the agent's reply here and finishes the turn. It also watches ${branch ?? "origin"} for a pushed result; choose Refresh / Mark done to finish sooner.`,
          ].join("\n");

          const readLogTaskId = Effect.fnUntraced(function* (session: AntigravityTerminalSession) {
            if (session.logFile === null) return;
            const log = yield* fileSystem
              .readFileString(session.logFile)
              .pipe(Effect.orElseSucceed(() => ""));
            const taskId = parseAntigravityLogConversationId(log);
            if (taskId === null || taskId === session.taskId) return;
            session.taskId = taskId;
            yield* recordTask(taskId);
          });

          const recordTask = Effect.fnUntraced(function* (taskId: string) {
            const known = providerThreads.get(turnInput.providerThread.id);
            const updated: OrchestrationV2ProviderThread = {
              ...(known ?? turnInput.providerThread),
              nativeThreadRef: providerRef(taskId, "weak"),
              status: "active",
              updatedAt: yield* DateTime.now,
            };
            yield* emitProviderThread(updated);
            yield* emitProviderCloudState(turn, { taskId, status: "running" });
          });

          const terminalSessionFor = Effect.fnUntraced(function* (threadId: string) {
            const key = terminalSessionKey(threadId, ANTIGRAVITY_CLOUD_TERMINAL_ID);
            const existing = terminalSessions.get(key);
            if (existing !== undefined) return existing;
            const screen = yield* loadAntigravityScreen();
            const created: AntigravityTerminalSession = {
              threadId,
              terminalId: ANTIGRAVITY_CLOUD_TERMINAL_ID,
              alive: false,
              outputTail: "",
              turnOutput: "",
              sawBusyInTurn: false,
              outputSequence: 0,
              screen,
              logFile: null,
              taskId: null,
            };
            terminalSessions.set(key, created);
            return created;
          });

          const waitForFreshReady = Effect.fnUntraced(function* (
            terminalManager: TerminalManager.TerminalManager["Service"],
            session: AntigravityTerminalSession,
          ): Effect.fn.Return<"ready" | "trust" | "interrupted" | "timeout"> {
            const startedAtMs = yield* Clock.currentTimeMillis;
            let lastSequence = session.outputSequence;
            let lastChangeAtMs = startedAtMs;
            while (true) {
              if (turn.interrupted) return "interrupted";
              yield* flushScreen(session.screen);
              const visible = antigravityScreenText(session.screen, true);
              if (TRUST_PROMPT_PATTERN.test(visible)) return "trust";
              const loading = /loading conversation|signing in\.\.\./iu.test(visible);
              if (!loading && antigravityCloudOutputReady(visible)) return "ready";
              const nowMs = yield* Clock.currentTimeMillis;
              if (session.outputSequence !== lastSequence) {
                lastSequence = session.outputSequence;
                lastChangeAtMs = nowMs;
              }
              // The echoed launch command also names Antigravity, so this only counts while agy
              // is running. Otherwise the prompt would be typed into a bare shell.
              const looksLikeRemote =
                !loading &&
                /remote|antigravity|gemini/iu.test(session.outputTail) &&
                !FIRST_RUN_PATTERN.test(session.outputTail);
              if (
                session.outputTail.length > 0 &&
                nowMs - lastChangeAtMs >= readyQuietMs &&
                looksLikeRemote &&
                (yield* antigravityRunning(terminalManager, session))
              ) {
                return "ready";
              }
              if (nowMs - startedAtMs >= readyTimeoutMs) {
                return looksLikeRemote && (yield* antigravityRunning(terminalManager, session))
                  ? "ready"
                  : "timeout";
              }
              yield* Effect.sleep(Duration.millis(200));
            }
          });

          // The prompt's cursor starts on Yes, so anything typed here would accept it for the user.
          const answerTrustPrompt = Effect.fnUntraced(function* (
            terminalManager: TerminalManager.TerminalManager["Service"],
            session: AntigravityTerminalSession,
          ) {
            const press = (data: string) =>
              terminalManager
                .write({
                  threadId: turnInput.threadId,
                  terminalId: ANTIGRAVITY_CLOUD_TERMINAL_ID,
                  data,
                })
                .pipe(
                  Effect.mapError((cause) =>
                    launchError(`Could not answer Antigravity's trust prompt: ${cause.message}`),
                  ),
                );
            const promptGone = Effect.gen(function* () {
              while (
                !turn.interrupted &&
                TRUST_PROMPT_PATTERN.test(antigravityScreenText(session.screen, true))
              ) {
                yield* Effect.sleep(Duration.millis(200));
                yield* flushScreen(session.screen);
              }
            });
            const ask = askCloudTrustQuestion({
              driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
              vendor: "Antigravity",
              folder: turnCwd,
              idAllocator,
              providerSessionId: sessionInput.providerSessionId,
              turnInput,
              providerTurn,
              emit,
              pending: pendingQuestions,
              ordinal: turn.nextItemOrdinal++,
            }).pipe(Effect.mapError((cause) => launchError(cause.message)));
            // It can also be answered in the live terminal, and Stop ends the wait.
            const trusted = yield* Effect.raceFirst(ask, promptGone.pipe(Effect.as(null)));
            if (trusted === null) return;
            if (
              trusted &&
              TRUST_YES_SELECTED_PATTERN.test(antigravityScreenText(session.screen, true))
            ) {
              yield* press("\r");
              return yield* promptGone.pipe(Effect.timeoutOption("10 seconds"), Effect.asVoid);
            }
            yield* press("\u0003");
            return yield* launchError(
              trusted
                ? "CT3 Code could not answer Antigravity's trust prompt. Open the live terminal, answer it there, then send again."
                : "Antigravity starts remote sessions only from a folder you trust. Send a message to be asked again.",
            );
          });

          const closeTerminalSession = Effect.fnUntraced(function* (
            terminalManager: TerminalManager.TerminalManager["Service"],
          ) {
            const key = terminalSessionKey(turnInput.threadId, ANTIGRAVITY_CLOUD_TERMINAL_ID);
            const existing = terminalSessions.get(key);
            terminalSessions.delete(key);
            if (existing !== undefined) {
              existing.screen.dispose();
              existing.outputTail = "";
              existing.turnOutput = "";
              if (existing.logFile !== null) {
                yield* fileSystem.remove(existing.logFile).pipe(Effect.ignore);
              }
            }
            yield* terminalManager
              .close({
                threadId: turnInput.threadId,
                terminalId: ANTIGRAVITY_CLOUD_TERMINAL_ID,
              })
              .pipe(Effect.ignore);
          });

          // Settles once agy has the conversation back, so a lost one fails the start instead of
          // the turn and the server can continue this turn in a new conversation.
          const reopened = yield* Deferred.make<
            void,
            ProviderAdapter.ProviderAdapterTurnStartError
          >();

          const sessionLostError = (lostTaskId: string) =>
            new ProviderAdapter.ProviderCloudSessionLostError({
              message: `Antigravity no longer has remote conversation ${lostTaskId}. Send a message to continue in a new one on ${branch ?? "the same branch"}.`,
            });

          const ensureLiveTerminal = Effect.fnUntraced(function* (
            knownTaskId: string | null,
          ): Effect.fn.Return<
            AntigravityTerminalSession,
            AntigravityCloudLaunchError | ProviderAdapter.ProviderCloudSessionLostError
          > {
            if (terminals === undefined) {
              return yield* launchError(
                "This server has no terminal to run the Antigravity remote session in. Antigravity remote turns can only start where CT3 Code runs a terminal.",
              );
            }
            let session = yield* terminalSessionFor(turnInput.threadId);
            if (knownTaskId !== null && session.taskId === null) {
              session.taskId = knownTaskId;
            }
            const agyRunning = yield* antigravityRunning(terminals, session);
            const agyLive = agyRunning || (yield* antigravityLiveInTerminal(terminals, session));
            if (session.alive && agyLive) {
              const expectedTaskId = knownTaskId ?? session.taskId;
              if (expectedTaskId !== null && session.logFile !== null) {
                const log = yield* fileSystem
                  .readFileString(session.logFile)
                  .pipe(Effect.orElseSucceed(() => ""));
                if (parseAntigravityLogResumeStatus(log, expectedTaskId) === "lost") {
                  yield* closeTerminalSession(terminals);
                  return yield* sessionLostError(expectedTaskId);
                }
              }
              if (livePromptDelayMs > 0) {
                yield* Effect.sleep(Duration.millis(livePromptDelayMs));
              }
              return session;
            }
            if (session.alive || agyRunning) {
              // Never write a shell launch command into a terminal that may still host a live agy TUI.
              yield* closeTerminalSession(terminals);
              session = yield* terminalSessionFor(turnInput.threadId);
              if (knownTaskId !== null) session.taskId = knownTaskId;
            }
            const snapshot = yield* terminals
              .open({
                threadId: turnInput.threadId,
                terminalId: ANTIGRAVITY_CLOUD_TERMINAL_ID,
                cwd: turnCwd,
                cols: ANTIGRAVITY_TERMINAL_COLS,
                rows: ANTIGRAVITY_TERMINAL_ROWS,
              })
              .pipe(
                Effect.mapError((cause) =>
                  launchError(`Could not open the live terminal: ${cause.message}`),
                ),
              );
            if (snapshot.status === "error") {
              return yield* launchError(
                snapshot.error
                  ? `Could not open the live terminal: ${snapshot.error}`
                  : "Could not open the live terminal.",
              );
            }
            session.alive = false;
            session.outputTail = "";
            session.screen.reset();
            const logDir = path.join(NodeOS.tmpdir(), "t3code-antigravity-cloud");
            yield* fileSystem.makeDirectory(logDir, { recursive: true }).pipe(Effect.ignore);
            // Delegated thread ids contain ":", which Windows file names cannot.
            session.logFile = path.join(
              logDir,
              `${turnInput.threadId.replaceAll(/[^\w-]+/gu, "_")}.log`,
            );
            if (session.taskId && partialConversationId(session.taskId)) {
              const previous = yield* fileSystem
                .readFileString(session.logFile)
                .pipe(Effect.orElseSucceed(() => ""));
              const full = parseAntigravityLogConversationId(previous);
              if (!full?.startsWith(session.taskId))
                return yield* launchError(
                  "The saved remote conversation ID is incomplete. Open Antigravity Agent View to find the original session.",
                );
              session.taskId = full;
            }
            yield* fileSystem.remove(session.logFile).pipe(Effect.ignore);
            const resumeTaskId = session.taskId ?? knownTaskId;
            const launchArgs = buildAntigravityCloudLaunchArgs({
              taskId: resumeTaskId,
              logFile: session.logFile,
              project: processEnvironment.CT3_ANTIGRAVITY_CLOUD_PROJECT,
              model: turnInput.modelSelection.model,
              effort: resolveAntigravityCloudEffort(turnInput.modelSelection.options),
            });
            const binaryPath = yield* resolveBinaryPath();
            const command = buildAntigravityCloudLaunchCommand(binaryPath, launchArgs, platform);
            yield* terminals
              .write({
                threadId: turnInput.threadId,
                terminalId: ANTIGRAVITY_CLOUD_TERMINAL_ID,
                data: `${command}\r`,
              })
              .pipe(
                Effect.mapError((cause) =>
                  launchError(`Could not start Antigravity remote: ${cause.message}`),
                ),
              );
            session.alive = true;
            let ready = yield* waitForFreshReady(terminals, session);
            if (ready === "trust") {
              yield* Deferred.succeed(reopened, undefined);
              yield* answerTrustPrompt(terminals, session);
              ready = yield* waitForFreshReady(terminals, session);
            }
            if (ready === "interrupted") {
              return yield* launchError("Antigravity remote launch was interrupted.");
            }
            if (ready !== "ready") {
              return yield* launchError(
                "Antigravity remote did not show its prompt in the live terminal. Open the live terminal to finish Google sign-in or first-run setup, then send again.",
              );
            }
            yield* flushScreen(session.screen);
            if (resumeTaskId !== null) {
              const screenLost = () =>
                /conversation not found/iu.test(antigravityScreenText(session.screen, true));
              if (screenLost()) {
                yield* closeTerminalSession(terminals);
                return yield* sessionLostError(resumeTaskId);
              }
              if (session.logFile !== null) {
                const verifyDeadlineMs = (yield* Clock.currentTimeMillis) + resumeVerifyTimeoutMs;
                while (true) {
                  const log = yield* fileSystem
                    .readFileString(session.logFile)
                    .pipe(Effect.orElseSucceed(() => ""));
                  const status = parseAntigravityLogResumeStatus(log, resumeTaskId);
                  if (status === "lost" || screenLost()) {
                    yield* closeTerminalSession(terminals);
                    return yield* sessionLostError(resumeTaskId);
                  }
                  if (status === "resumed" || !/Resuming conversation /iu.test(log)) break;
                  if (turn.interrupted) {
                    return yield* launchError("Antigravity remote launch was interrupted.");
                  }
                  if ((yield* Clock.currentTimeMillis) >= verifyDeadlineMs) break;
                  yield* Effect.sleep(Duration.millis(250));
                  yield* flushScreen(session.screen);
                }
              }
            }
            const parsedTaskId = parseAntigravityConversationId(session.outputTail);
            if (parsedTaskId !== null) {
              session.taskId = parsedTaskId;
            }
            return session;
          });

          // Ends when the TUI is back at its prompt, origin gained the result, or Refresh / Mark
          // done or Stop arrives. A diff-rendering TUI only reprints a footer that changed, so
          // the whole tail, not just this turn's output, says which footer is showing now.
          const watchTurn = Effect.fnUntraced(function* (
            live: AntigravityTerminalSession,
            submittedAtMs: number,
            prompt: string,
          ) {
            const completion = yield* Deferred.make<CloudWatchOutcome>();
            activeCloudWatches.set(turnInput.threadId, completion);
            if (antigravityCloudWatches.consumePending(turnInput.threadId)) {
              Deferred.doneUnsafe(completion, Exit.succeed("completed"));
            }
            return yield* Effect.gen(function* () {
              let baseline: ReadonlyMap<string, string> = noRefs;
              if (branch !== null) {
                const remote = yield* lsRemoteRefs(turnCwd, branch);
                baseline = turnBaseSha
                  ? new Map([[`refs/heads/${branch}`, turnBaseSha]])
                  : reattach
                    ? yield* cloudReattachBaseline(runGitSafe, { cwd: turnCwd, branch, remote })
                    : remote;
                // After a restart the branch may already have moved, so look before the first wait.
                if (cloudBranchAdvanced({ baseline, next: remote, branch })) {
                  return "completed" as const;
                }
              }
              let lastGitAtMs = submittedAtMs;
              let lastSequence = live.outputSequence;
              let lastChangeAtMs = submittedAtMs;
              let sawBusy = false;
              while (true) {
                const outcome = yield* Effect.raceFirst(
                  Deferred.await(completion),
                  Effect.sleep(Duration.millis(idlePollMs)).pipe(Effect.as("tick" as const)),
                );
                if (outcome !== "tick") return outcome;
                const nowMs = yield* Clock.currentTimeMillis;
                if (live.outputSequence !== lastSequence) {
                  lastSequence = live.outputSequence;
                  lastChangeAtMs = nowMs;
                }
                if (reattach && live.taskId !== null && live.logFile !== null) {
                  const log = yield* fileSystem
                    .readFileString(live.logFile)
                    .pipe(Effect.orElseSucceed(() => ""));
                  if (parseAntigravityLogResumeStatus(log, live.taskId) === "lost") {
                    const lostTaskId = live.taskId;
                    if (terminals !== undefined) {
                      yield* closeTerminalSession(terminals);
                    }
                    return yield* sessionLostError(lostTaskId);
                  }
                }
                yield* readLogTaskId(live);
                sawBusy = sawBusy || live.sawBusyInTurn;
                const sinceSubmitMs = nowMs - submittedAtMs;
                if (
                  sinceSubmitMs >= idleMinMs &&
                  nowMs - lastChangeAtMs >= idleQuietMs &&
                  (sawBusy || reattach || sinceSubmitMs >= idleGraceMs) &&
                  antigravityCloudTurnIdle(antigravityScreenText(live.screen, true))
                ) {
                  if (
                    !sawBusy &&
                    !reattach &&
                    !live.turnOutput.toLowerCase().includes(promptSnippet(prompt))
                  ) {
                    return yield* launchError(
                      "Antigravity returned to the prompt without acknowledging this message. Check the live terminal for a welcome screen or sign-in request before retrying.",
                    );
                  }
                  return "idle" as const;
                }
                if (branch !== null && nowMs - lastGitAtMs >= pollIntervalMs) {
                  lastGitAtMs = nowMs;
                  const next = yield* lsRemoteRefs(turnCwd, branch);
                  if (cloudBranchAdvanced({ baseline, next, branch })) return "completed" as const;
                }
              }
            }).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  if (activeCloudWatches.get(turnInput.threadId) === completion) {
                    activeCloudWatches.delete(turnInput.threadId);
                  }
                }),
              ),
            );
          });

          const runTurn = Effect.gen(function* () {
            const terminalKey = terminalSessionKey(
              turnInput.threadId,
              ANTIGRAVITY_CLOUD_TERMINAL_ID,
            );
            const recordedTaskId =
              turnInput.providerThread.nativeThreadRef?.nativeId ??
              ownCloudTaskId(turnInput.appThread, ANTIGRAVITY_CLOUD_DRIVER_KIND) ??
              null;
            // A thread that dropped its conversation, for another model, must not type into it.
            if (
              terminals !== undefined &&
              recordedTaskId === null &&
              terminalSessions.get(terminalKey)?.taskId
            ) {
              yield* closeTerminalSession(terminals);
            }
            const knownTaskId = recordedTaskId ?? terminalSessions.get(terminalKey)?.taskId ?? null;
            // The opening preamble (clone/checkout, env key) goes to the provider only; the
            // stored message stays exactly what the user typed.
            const providerCloud = turnInput.appThread.providerCloud;
            const promptText =
              needsCloudCheckout(turnInput.appThread, ANTIGRAVITY_CLOUD_DRIVER_KIND) &&
              providerCloud?.branch
                ? antigravityCloudOpeningPreamble(
                    providerCloud.branch,
                    cloudEnvDecryptStepForRef(providerCloud.envRef),
                    providerCloud.remoteUrl,
                    processEnvironment.CT3_ANTIGRAVITY_CLOUD_PROJECT,
                  ) + messagePrompt
                : messagePrompt;
            if (knownTaskId === null) yield* Deferred.succeed(reopened, undefined);
            const live = yield* ensureLiveTerminal(knownTaskId);
            yield* Deferred.succeed(reopened, undefined);
            if (turn.interrupted) {
              yield* finishTurn(turn, { status: "interrupted" });
              return;
            }
            if (terminals === undefined) {
              return yield* launchError(
                "This server has no terminal to run the Antigravity remote session in.",
              );
            }
            // agy 1.6 opens with a dismissable notice that swallows input until Escape clears it.
            for (let n = 0; n < 4; n++) {
              yield* flushScreen(live.screen);
              if (!/esc to dismiss/iu.test(antigravityScreenText(live.screen, true))) break;
              yield* terminals
                .write({
                  threadId: turnInput.threadId,
                  terminalId: ANTIGRAVITY_CLOUD_TERMINAL_ID,
                  data: "\u001b",
                })
                .pipe(Effect.ignore);
              yield* Effect.sleep(Duration.millis(500));
            }
            yield* flushScreen(live.screen);
            if (
              /esc to dismiss/iu.test(antigravityScreenText(live.screen, true)) ||
              !(yield* waitForAntigravityRunning(terminals, live))
            ) {
              return yield* launchError(
                "Antigravity is not accepting input. Check the live terminal and retry.",
              );
            }
            turn.promptSent = true;
            if (reattach) {
              // The resumed conversation prints its history, which may hold the answer already.
              live.turnOutput = live.outputTail;
              live.sawBusyInTurn = antigravityCloudTurnWorked(live.turnOutput);
            } else {
              live.turnOutput = "";
              live.sawBusyInTurn = false;
              // Bracketed paste keeps a multi-line prompt in the TUI editor until Enter submits it.
              yield* terminals
                .write({
                  threadId: turnInput.threadId,
                  terminalId: ANTIGRAVITY_CLOUD_TERMINAL_ID,
                  data: terminalPrompt(promptText),
                })
                .pipe(
                  Effect.mapError((cause) =>
                    launchError(
                      `Could not send to the Antigravity remote terminal: ${cause.message}`,
                    ),
                  ),
                );
            }
            const submittedAtMs = yield* Clock.currentTimeMillis;
            const taskId = live.taskId ?? knownTaskId;
            if (taskId !== null) {
              yield* recordTask(taskId);
            }
            yield* emitAssistantNote(
              reattach ? reattachText : statusText,
              reattach ? "reattach" : "status",
            );
            if (turn.interrupted) {
              yield* finishTurn(turn, { status: "interrupted" });
              return;
            }
            const outcome = yield* watchTurn(live, submittedAtMs, promptText);
            if (turn.interrupted || outcome === "interrupted") {
              yield* finishTurn(turn, { status: "interrupted" });
              return;
            }
            let sawReply = false;
            let pushDenied = false;
            // A branch push or Mark done can land mid-answer; only a settled TUI has a whole reply.
            yield* flushScreen(live.screen);
            if (
              outcome === "idle" ||
              antigravityCloudTurnIdle(antigravityScreenText(live.screen, true))
            ) {
              const reply = extractAntigravityCloudReply({
                output: antigravityScreenText(live.screen),
                prompt: reattach ? turnInput.message.text : promptText,
              });
              if (reply.length > 0) {
                sawReply = true;
                pushDenied = /could not read Username|GitHub is not connected/u.test(
                  // The terminal wraps the reply anywhere.
                  reply.replaceAll(/\s+/gu, " "),
                );
                yield* emitAssistantNote(reply, "reply");
              } else if (outcome === "idle") {
                yield* emitAssistantNote(
                  "Antigravity remote finished this turn, but CT3 Code could not read its reply from the terminal. The reply is in the live terminal.",
                  "reply",
                );
              }
            }
            if (branch && turnBaseSha) {
              const summary = yield* gatherCloudBranchSummary(runGitSafe, {
                cwd: turnCwd,
                branch,
                baseline: new Map([[`refs/heads/${branch}`, turnBaseSha]]),
                next: yield* lsRemoteRefs(turnCwd, branch),
              });
              turn.resultSha = summary?.head;
              if (summary === null && pushDenied) {
                yield* emitCloudPushBlocked({
                  driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
                  vendor: "Antigravity",
                  idAllocator,
                  turnInput,
                  providerTurn,
                  emit,
                  ordinal: turn.nextItemOrdinal++,
                });
              }
              const pushed = summary === null ? null : cloudPushedFilesFields(summary.files);
              if (pushed !== null) {
                yield* makeCloudToolItemEmitter({
                  driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
                  idAllocator,
                  turnInput,
                  providerTurn,
                  emit,
                })({
                  nativeItemId: `${providerTurn.id}:pushed`,
                  ordinal: turn.nextItemOrdinal++,
                  done: true,
                  failed: false,
                  fields: pushed,
                });
              }
              // The agent's own reply is the turn's answer; this note only stands in for one.
              if (!sawReply) {
                yield* emitAssistantNote(
                  summary
                    ? formatCloudBranchSummary(summary)
                    : `No new push verified on ${branch}. Check GitHub access in the remote project before bringing back edits.`,
                  "result",
                );
              }
            }
            yield* finishTurn(turn, { status: "completed" });
          }).pipe(
            Effect.provideService(Scope.Scope, turnScope),
            Effect.catchCause(
              Effect.fnUntraced(function* (cause) {
                const squashed = Cause.squash(cause);
                if (turn.interrupted) return yield* finishTurn(turn, { status: "interrupted" });
                // A re-attached turn was already prompted, so it must not run again elsewhere.
                if (Predicate.isTagged(squashed, "ProviderCloudSessionLostError") && !reattach) {
                  const failedStart = yield* Deferred.fail(
                    reopened,
                    new ProviderAdapter.ProviderAdapterTurnStartError({
                      driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
                      threadId: turnInput.threadId,
                      providerThreadId: turnInput.providerThread.id,
                      runId: turnInput.runId,
                      cause: squashed,
                    }),
                  );
                  if (failedStart) {
                    activeTurns.delete(providerTurn.id);
                    return;
                  }
                }
                yield* finishTurn(turn, {
                  status: "failed",
                  message:
                    squashed instanceof Error
                      ? squashed.message
                      : "Antigravity remote failed to run.",
                });
              }),
            ),
            Effect.ensuring(Deferred.succeed(reopened, undefined)),
            Effect.ensuring(Scope.close(turnScope, Exit.void)),
          );
          yield* runTurn.pipe(Effect.forkIn(scope));
          yield* Deferred.await(reopened);
        });

        yield* emit({
          type: "provider_session.updated",
          driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
          providerSession: sessionEntity,
        });

        return {
          instanceId: input.instanceId,
          driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
          providerSessionId: sessionInput.providerSessionId,
          providerSession: sessionEntity,
          canResumeAfterRestart: true,
          events: Stream.fromQueue(events),
          ensureThread,
          resumeThread: Effect.fn("AntigravityCloudAdapterV2.resumeThread")((resumeInput) =>
            Effect.sync(() => {
              const resumed = {
                ...resumeInput.providerThread,
                providerSessionId: sessionInput.providerSessionId,
              };
              providerThreads.set(resumed.id, resumed);
              return resumed;
            }),
          ),
          startTurn,
          steerTurn: Effect.fn("AntigravityCloudAdapterV2.steerTurn")(function* (steerInput) {
            const active = activeTurns.get(steerInput.providerTurnId);
            const live = terminalSessions.get(
              terminalSessionKey(steerInput.threadId, ANTIGRAVITY_CLOUD_TERMINAL_ID),
            );
            if (
              terminals === undefined ||
              active === undefined ||
              active.interrupted ||
              !active.promptSent ||
              active.turnInput.threadId !== steerInput.threadId ||
              active.turnInput.runId !== steerInput.runId ||
              live?.alive !== true
            ) {
              return yield* protocolError("Antigravity is not accepting input for this turn.");
            }
            if (!steerInput.message.text.trim() || steerInput.message.attachments.length > 0) {
              return yield* protocolError(
                "Antigravity remote steering requires a text-only message.",
              );
            }
            // Without a running agy the same keystrokes would reach the user's shell.
            const running = yield* antigravityLiveInTerminal(terminals, live);
            if (!running || active.interrupted || active.terminalEmitted) {
              return yield* protocolError("The Antigravity remote terminal is no longer active.");
            }
            yield* terminals
              .write({
                threadId: steerInput.threadId,
                terminalId: live.terminalId,
                // Alt+M sends after the current step. Enter can queue a separate turn.
                data: terminalPrompt(steerInput.message.text, "\u001bm"),
              })
              .pipe(Effect.mapError((cause) => protocolError(cause.message)));
          }),
          interruptTurn: Effect.fn("AntigravityCloudAdapterV2.interruptTurn")(
            function* (interruptInput) {
              const active = activeTurns.get(interruptInput.providerTurnId);
              if (active === undefined) return;
              active.interrupted = true;
              if (terminals !== undefined) {
                // Escape cancels the remote response in the live TUI; the session itself stays up.
                yield* terminals
                  .write({
                    threadId: active.turnInput.threadId,
                    terminalId: ANTIGRAVITY_CLOUD_TERMINAL_ID,
                    data: "\u001b",
                  })
                  .pipe(Effect.ignoreCause({ log: true }));
              }
              const watch = activeCloudWatches.get(active.turnInput.threadId);
              if (watch !== undefined) {
                Deferred.doneUnsafe(watch, Exit.succeed("interrupted"));
              }
            },
          ),
          respondToRuntimeRequest: Effect.fn("AntigravityCloudAdapterV2.respondToRuntimeRequest")(
            function* (responseInput) {
              const question = pendingQuestions.get(responseInput.requestId);
              if (question === undefined || responseInput.answers === undefined) {
                return yield* new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
                  driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
                  requestId: responseInput.requestId,
                  cause: protocolError("Antigravity remote is no longer waiting for this answer."),
                });
              }
              yield* Deferred.succeed(question, responseInput.answers);
            },
          ),
          readThreadSnapshot: Effect.fn("AntigravityCloudAdapterV2.readThreadSnapshot")(
            function* (snapshotInput) {
              return yield* protocolError(
                `Antigravity remote thread ${snapshotInput.providerThread.id} cannot be read back; follow it in the live terminal.`,
              );
            },
          ),
          rollbackThread: Effect.fn("AntigravityCloudAdapterV2.rollbackThread")(
            function* (rollbackInput) {
              return yield* new ProviderAdapter.ProviderAdapterRollbackThreadError({
                driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
                providerThreadId: rollbackInput.providerThread.id,
                cause: protocolError("Antigravity remote threads cannot be rolled back."),
              });
            },
          ),
          forkThread: Effect.fn("AntigravityCloudAdapterV2.forkThread")(function* (forkInput) {
            return yield* new ProviderAdapter.ProviderAdapterForkThreadError({
              driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
              providerThreadId: forkInput.sourceProviderThread.id,
              cause: protocolError("Antigravity remote threads cannot be forked."),
            });
          }),
        } satisfies ProviderAdapter.ProviderAdapterSessionRuntime;
      }),
    });
  },
);
