import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

/**
 * Claude Code has no command that prints a cloud session's transcript, and its API is not public.
 * The CLI does give its model a built-in tool that reads one, so a read starts the CLI with a small
 * model that calls the tool once, takes the raw tool result, and stops the CLI before the model
 * sees it. The model never relays the text, so the transcript is exact and cannot steer it.
 */
const LIST_EVENTS_TOOL = "mcp__claude-code-remote__list_events";
const RELAY_MODEL = "haiku";
const READ_TIMEOUT_MS = 45_000;
const PAGE_LIMIT = 100;
const RELAY_PROMPT =
  "You are a relay. Call the tool named in the message once with exactly the given arguments, then stop.";
// `--tools ""` also drops the built-in cloud tool, so every other tool is refused by name instead.
const REFUSED_TOOLS = [
  "Task",
  "Bash",
  "CronCreate",
  "CronDelete",
  "CronList",
  "Edit",
  "EnterWorktree",
  "ExitWorktree",
  "Glob",
  "Grep",
  "ListAgents",
  "McpTaskCheck",
  "Monitor",
  "NotebookEdit",
  "PowerShell",
  "PushNotification",
  "Read",
  "RemoteTrigger",
  "ReportFindings",
  "SavePlugin",
  "ScheduleWakeup",
  "SendMessage",
  "Skill",
  "TaskStop",
  "WebSearch",
  "WebFetch",
  "Write",
  "ToolSearch",
  "AskUserQuestion",
  "EnterPlanMode",
  "ExitPlanMode",
  "SendToProject",
  "SendToProjectContext",
];

export class ClaudeCloudTranscriptError extends Schema.TaggedError<ClaudeCloudTranscriptError>()(
  "ClaudeCloudTranscriptError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Claude cloud transcript could not be read: ${this.detail}`;
  }
}

export type ClaudeCloudEvent =
  | { readonly type: "prompt"; readonly text: string }
  | { readonly type: "reply"; readonly text: string }
  | { readonly type: "tool_call"; readonly name: string; readonly input: string }
  | { readonly type: "tool_output"; readonly text: string; readonly failed: boolean }
  | { readonly type: "turn_end" };

export interface ClaudeCloudEventPage {
  readonly events: ReadonlyArray<ClaudeCloudEvent>;
  readonly firstId: string | null;
  readonly lastId: string | null;
  readonly more: boolean;
}

const FOOTER = /^\[(no )?more pages · first (\S+) · last (\S+)\]$/u;
const STAMP = String.raw`\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC`;
// Session text is indented, so only the reader's own labels start a line with a bracket.
const LABELS = [
  ["tool_call", new RegExp(`^\\[Claude calls (.+?) ${STAMP}.*\\]$`, "u")],
  ["tool_output", new RegExp(`^\\[tool output ${STAMP}.*\\]$`, "u")],
  ["tool_error", new RegExp(`^\\[tool error ${STAMP}.*\\]$`, "u")],
  ["prompt", new RegExp(`^\\[message to Claude ${STAMP}.*\\]$`, "u")],
  ["reply", new RegExp(`^\\[Claude ${STAMP}.*\\]$`, "u")],
  ["turn_end", /^\[turn ended\b.*\]$/u],
] as const;

function parseClaudeCloudEventPage(text: string): ClaudeCloudEventPage {
  const events: Array<ClaudeCloudEvent> = [];
  let firstId: string | null = null;
  let lastId: string | null = null;
  let more = false;
  let open: { readonly kind: (typeof LABELS)[number][0]; readonly name: string } | undefined;
  let body: Array<string> = [];
  const close = () => {
    if (open === undefined) return;
    const content = body.join("\n").trimEnd();
    if (open.kind === "turn_end") events.push({ type: "turn_end" });
    else if (open.kind === "tool_call")
      events.push({ type: "tool_call", name: open.name, input: content });
    else if (open.kind === "tool_output" || open.kind === "tool_error")
      events.push({ type: "tool_output", text: content, failed: open.kind === "tool_error" });
    else events.push({ type: open.kind, text: content });
    open = undefined;
  };
  for (const line of text.split(/\r?\n/u)) {
    if (line.startsWith("[")) {
      const footer = FOOTER.exec(line);
      if (footer !== null) {
        close();
        more = footer[1] === undefined;
        firstId = footer[2] ?? null;
        lastId = footer[3] ?? null;
        continue;
      }
      const label = LABELS.map(([kind, pattern]) => ({ kind, match: pattern.exec(line) })).find(
        ({ match }) => match !== null,
      );
      close();
      if (label !== undefined) {
        open = { kind: label.kind, name: label.match?.[1] ?? "" };
        body = [];
      }
      continue;
    }
    if (open !== undefined) body.push(line.startsWith("  ") ? line.slice(2) : line);
  }
  close();
  return { events, firstId, lastId, more };
}

const RelayLine = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literal("user"),
    message: Schema.Struct({
      content: Schema.Array(
        Schema.Struct({
          type: Schema.Literal("tool_result"),
          is_error: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
          content: Schema.Union([
            Schema.String,
            Schema.Array(Schema.Struct({ text: Schema.optionalKey(Schema.String) })),
          ]),
        }),
      ),
    }),
  }),
);
const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeRelayLine = Schema.decodeUnknownOption(RelayLine);

/** The tool result carried by one stream-json line, or undefined for every other line. */
function relayToolResult(
  line: string,
): { readonly text: string; readonly failed: boolean } | undefined {
  const result = Option.getOrUndefined(decodeRelayLine(line))?.message.content[0];
  if (result === undefined) return undefined;
  return {
    text:
      typeof result.content === "string"
        ? result.content
        : result.content.map((part) => part.text ?? "").join(""),
    failed: result.is_error === true,
  };
}

export interface ClaudeCloudEventCursor {
  readonly after?: string;
  readonly before?: string;
  readonly limit?: number;
}

export type ReadClaudeCloudEvents = (input: {
  readonly sessionId: string;
  readonly cwd: string;
  readonly cursor: ClaudeCloudEventCursor;
}) => Effect.Effect<ClaudeCloudEventPage, ClaudeCloudTranscriptError>;

export function makeClaudeCloudEventReader(options: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly binaryPath: string;
  readonly environment: NodeJS.ProcessEnv;
}): ReadClaudeCloudEvents {
  // A nested CLI refuses or changes behavior when it sees its parent's own session variables.
  const environment: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(options.environment).filter(
      ([name]) => !/^(?:CLAUDECODE$|CLAUDE_CODE_(?!OAUTH_TOKEN|USE_)|CLAUDE_AGENT_SDK)/u.test(name),
    ),
  );
  environment.MAX_THINKING_TOKENS = "0";
  const args = [
    "--model",
    RELAY_MODEL,
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--no-session-persistence",
    "--setting-sources",
    "",
    // Without this every connected claude.ai tool is sent along, about 150k tokens a read.
    "--settings",
    '{"disableClaudeAiConnectors":true}',
    "--system-prompt",
    RELAY_PROMPT,
    "--allowedTools",
    LIST_EVENTS_TOOL,
    "--tools",
    "default",
    "--disallowedTools",
    ...REFUSED_TOOLS,
  ];
  return Effect.fn("ClaudeCloudTranscript.read")(
    function* ({ sessionId, cwd, cursor }) {
      const request = yield* encodeRequest({
        session_id: sessionId,
        ...(cursor.after === undefined ? {} : { after_id: cursor.after }),
        ...(cursor.before === undefined ? {} : { before_id: cursor.before }),
        limit: cursor.limit ?? PAGE_LIMIT,
      });
      const command = yield* resolveSpawnCommand(options.binaryPath, args, {
        env: environment,
        extendEnv: false,
      });
      const child = yield* options.spawner.spawn(
        ChildProcess.make(command.command, command.args, {
          cwd,
          env: environment,
          extendEnv: false,
          stdin: "pipe",
          stdout: "pipe",
          stderr: "ignore",
          shell: command.shell,
        }),
      );
      yield* Stream.run(
        Stream.make(new TextEncoder().encode(`Call ${LIST_EVENTS_TOOL} with ${request}`)),
        child.stdin,
      );
      const result = yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.map(relayToolResult),
        Stream.filter((line) => line !== undefined),
        Stream.runHead,
      );
      yield* child.kill().pipe(Effect.ignore);
      if (Option.isNone(result)) {
        return yield* new ClaudeCloudTranscriptError({
          detail: "Claude Code returned no session events.",
        });
      }
      if (result.value.failed) {
        return yield* new ClaudeCloudTranscriptError({ detail: result.value.text.slice(0, 500) });
      }
      return parseClaudeCloudEventPage(result.value.text);
    },
    Effect.scoped,
    Effect.timeout(Duration.millis(READ_TIMEOUT_MS)),
    Effect.mapError((cause) =>
      cause._tag === "ClaudeCloudTranscriptError"
        ? cause
        : new ClaudeCloudTranscriptError({ detail: "the read did not finish.", cause }),
    ),
  );
}

const MAX_OUTPUT_CHARS = 8_000;
const limitOutput = (text: string) =>
  text.length <= MAX_OUTPUT_CHARS
    ? text
    : `${text.slice(0, MAX_OUTPUT_CHARS / 2)}\n[… ${text.length - MAX_OUTPUT_CHARS} characters left out …]\n${text.slice(-MAX_OUTPUT_CHARS / 2)}`;

/** Session upkeep that is not work on the task. */
const HIDDEN_TOOLS = new Set(["WrapUp", "ToolSearch"]);
// Cloud sessions check repositories out here; the thread shows paths from the repository root.
const CLOUD_CHECKOUT = /^\/(?:home\/user|workspace)\/[^/]+\//u;

interface ItemProgress {
  /** Position since the turn's cursor, so a second pass after a restart writes the same items. */
  readonly index: number;
  readonly done: boolean;
  readonly failed: boolean;
}

export type ClaudeCloudItem = ItemProgress &
  (
    | { readonly type: "message"; readonly text: string }
    | {
        readonly type: "command";
        readonly input: string;
        readonly description?: string;
        readonly output?: string;
        readonly exitCode?: number;
      }
    | {
        readonly type: "file";
        readonly fileName: string;
        readonly operation: "edit" | "write";
        readonly oldStr?: string;
        readonly newStr?: string;
      }
    | {
        readonly type: "tool";
        readonly toolName: string;
        readonly input: unknown;
        readonly output?: string;
      }
  );

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function parseInput(input: string): Readonly<Record<string, unknown>> | undefined {
  const parsed = Option.getOrUndefined(decodeJson(input));
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : undefined;
}

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

/** A question the cloud agent asked, which it can only get answered by a follow-up message here. */
function questionText(input: Readonly<Record<string, unknown>> | undefined): string | undefined {
  if (!Array.isArray(input?.questions)) return undefined;
  const lines = (input.questions as ReadonlyArray<Record<string, unknown>>).flatMap((question) => [
    text(question.question) ?? "",
    ...(Array.isArray(question.options)
      ? (question.options as ReadonlyArray<Record<string, unknown>>).map(
          (option) =>
            `- ${text(option.label) ?? ""}${text(option.description) ? `: ${text(option.description)}` : ""}`,
        )
      : []),
  ]);
  return lines.join("\n").trim() || undefined;
}

function callItem(
  index: number,
  call: Extract<ClaudeCloudEvent, { type: "tool_call" }>,
): ClaudeCloudItem {
  const input = parseInput(call.input);
  const progress = { index, done: false, failed: false };
  if (call.name === "Bash" || call.name === "PowerShell") {
    const description = text(input?.description);
    return {
      ...progress,
      type: "command",
      input: text(input?.command) ?? call.input,
      ...(description === undefined ? {} : { description }),
    };
  }
  const fileName = text(input?.file_path);
  if (fileName !== undefined && (call.name === "Edit" || call.name === "Write")) {
    const oldStr = text(input?.old_string);
    const newStr = text(input?.new_string) ?? text(input?.content);
    return {
      ...progress,
      type: "file",
      fileName: fileName.replace(CLOUD_CHECKOUT, ""),
      operation: call.name === "Edit" ? "edit" : "write",
      ...(oldStr === undefined ? {} : { oldStr }),
      ...(newStr === undefined ? {} : { newStr }),
    };
  }
  const question = call.name === "AskUserQuestion" ? questionText(input) : undefined;
  if (question !== undefined) return { ...progress, type: "message", done: true, text: question };
  return { ...progress, type: "tool", toolName: call.name, input: input ?? call.input };
}

function withOutput(
  item: ClaudeCloudItem,
  output: Extract<ClaudeCloudEvent, { type: "tool_output" }>,
): ClaudeCloudItem {
  const finished = { done: true, failed: output.failed };
  if (item.type === "command") {
    const exitCode = output.failed ? /^Exit code (\d+)\n?/u.exec(output.text) : null;
    return {
      ...item,
      ...finished,
      output: limitOutput(exitCode ? output.text.slice(exitCode[0].length) : output.text),
      ...(exitCode ? { exitCode: Number(exitCode[1]) } : output.failed ? {} : { exitCode: 0 }),
    };
  }
  return item.type === "tool"
    ? { ...item, ...finished, output: limitOutput(output.text) }
    : { ...item, ...finished };
}

/**
 * Folds transcript pages into the thread's items. `apply` returns only the items a page changed.
 * Rows carry no tool ids, so results pair with the oldest call still waiting, as Claude lists them.
 */
export function makeClaudeCloudItemFold() {
  const waiting: Array<ClaudeCloudItem | null> = [];
  let nextIndex = 0;
  let ended = false;
  return {
    apply: (events: ReadonlyArray<ClaudeCloudEvent>): ReadonlyArray<ClaudeCloudItem> => {
      const changed = new Map<number, ClaudeCloudItem>();
      for (const event of events) {
        ended = event.type === "turn_end";
        if (event.type === "reply") {
          const index = nextIndex++;
          if (event.text.length > 0)
            changed.set(index, {
              index,
              type: "message",
              text: event.text,
              done: true,
              failed: false,
            });
        } else if (event.type === "tool_call") {
          if (HIDDEN_TOOLS.has(event.name)) {
            waiting.push(null);
            continue;
          }
          const item = callItem(nextIndex++, event);
          waiting.push(item);
          changed.set(item.index, item);
        } else if (event.type === "tool_output") {
          const call = waiting.shift();
          if (call != null && call.type !== "message")
            changed.set(call.index, withOutput(call, event));
        } else if (event.type === "turn_end") {
          // A call the turn ended without answering was cancelled.
          for (const call of waiting.splice(0)) {
            if (call !== null && call.type !== "message")
              changed.set(call.index, { ...call, done: true, failed: true });
          }
        }
      }
      return [...changed.values()];
    },
    /** Whether the newest event read is the end of a turn. */
    ended: () => ended,
  };
}
