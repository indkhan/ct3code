import {
  TERMINAL_BRACKETED_PASTE_END,
  TERMINAL_BRACKETED_PASTE_START,
} from "@t3tools/contracts/terminal";
import type * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import XtermHeadless from "@xterm/headless";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

const COLS = 200;
const ROWS = 42;
const RULE = /^\s*[─━]{20,}\s*$/u;
const WORKING = /^\s*[•◦]\s*.*esc to interrupt/iu;
const WORKED_FOR = /^\s*▸\s*Worked for\b/u;
const PROMPT = /^›\s/u;

export interface CodexCloudScreen {
  /** The input box is on screen, so the session has loaded. */
  readonly loaded: boolean;
  readonly working: boolean;
  readonly composer: string;
  /** What the agent said last in answer to the newest prompt. */
  readonly reply: string;
}

/** Reads what `codex resume --cloud` draws: the conversation, then an input box between two rules. */
function readCodexCloudScreen(lines: ReadonlyArray<string>): CodexCloudScreen {
  const bottom = lines.findLastIndex((line) => RULE.test(line));
  const top =
    bottom === -1 ? -1 : lines.findLastIndex((line, at) => at < bottom && RULE.test(line));
  const loaded = top !== -1 && PROMPT.test(lines[top + 1] ?? "");
  if (!loaded) return { loaded, working: false, composer: "", reply: "" };
  const history = lines.slice(0, top);
  const turn = history.slice(history.findLastIndex((line) => PROMPT.test(line)) + 1);
  const answer = turn.slice(turn.findLastIndex((line) => WORKED_FOR.test(line)) + 1);
  const start = answer.findIndex((line) => /^•\s/u.test(line));
  return {
    loaded,
    working: turn.some((line) => WORKING.test(line)),
    composer: lines
      .slice(top + 1, bottom)
      .join("\n")
      .replace(PROMPT, "")
      .trim(),
    reply:
      start === -1
        ? ""
        : answer
            .slice(start)
            .map((line) => line.replace(/^(?:•\s| {2})/u, "").trimEnd())
            .join("\n")
            .trim(),
  };
}

export interface CodexCloudTerminal {
  readonly read: Effect.Effect<CodexCloudScreen>;
  readonly exited: () => boolean;
  /** Types a message into the running turn. False when Codex did not take it. */
  readonly submit: (text: string) => Effect.Effect<boolean>;
  readonly pressEscape: Effect.Effect<void>;
  /** Polls until `done` holds; false when the terminal closed or `timeout` passed first. */
  readonly waitFor: (
    done: (screen: CodexCloudScreen) => boolean,
    timeout: Duration.Input,
  ) => Effect.Effect<boolean>;
}

/**
 * The interactive client on a cloud session. `codex exec --cloud` is the structured stream, but it
 * cannot take a second message or be opened again, so steering and catching up after a restart
 * read this screen instead.
 */
export const attachCodexCloudTerminal = Effect.fn("attachCodexCloudTerminal")(function* (input: {
  readonly pty: PtyAdapter.PtyAdapter["Service"];
  readonly shell: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
}) {
  const terminal = yield* input.pty.spawn({
    shell: input.shell,
    args: [...input.args],
    cwd: input.cwd,
    cols: COLS,
    rows: ROWS,
    env: { ...input.env, TERM: "xterm-256color" },
  });
  const screen = new XtermHeadless.Terminal({
    cols: COLS,
    rows: ROWS,
    scrollback: 5_000,
    allowProposedApi: true,
  });
  let closed = false;
  const unsubscribe = terminal.onData((chunk) => screen.write(chunk));
  const unsubscribeExit = terminal.onExit(() => {
    closed = true;
  });
  // Codex asks the terminal for its cursor and colors, and draws nothing until it answers.
  const replies = screen.onData((data) => {
    if (!closed) terminal.write(data);
  });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closed = true;
      unsubscribe();
      unsubscribeExit();
      replies.dispose();
      screen.dispose();
      terminal.kill();
    }),
  );

  let skippedUpdate = false;
  const read = Effect.gen(function* () {
    yield* Effect.callback<void>((resume) => {
      screen.write("", () => resume(Effect.void));
    });
    const buffer = screen.buffer.active;
    const lines = Array.from(
      { length: buffer.length },
      (_, at) => buffer.getLine(at)?.translateToString(true) ?? "",
    );
    if (
      !skippedUpdate &&
      lines.some((line) => /update available/iu.test(line)) &&
      lines.some((line) => /esc(?: to)? skip/iu.test(line))
    ) {
      skippedUpdate = true;
      terminal.write("\u001b");
    }
    return readCodexCloudScreen(lines);
  });

  const waitFor: CodexCloudTerminal["waitFor"] = Effect.fn("CodexCloudTerminal.waitFor")(
    function* (done, timeout) {
      const polling = Effect.gen(function* () {
        while (!closed) {
          if (done(yield* read)) return true;
          yield* Effect.sleep(Duration.millis(100));
        }
        return false;
      });
      return Option.getOrElse(yield* Effect.timeoutOption(polling, timeout), () => false);
    },
  );

  const submit: CodexCloudTerminal["submit"] = Effect.fn("CodexCloudTerminal.submit")(
    function* (text) {
      const empty = (yield* read).composer;
      terminal.write(
        `${TERMINAL_BRACKETED_PASTE_START}${text.replaceAll("\u001b", "")}${TERMINAL_BRACKETED_PASTE_END}`,
      );
      // An Enter that arrives with the paste becomes part of it, and the message is never sent.
      if (!(yield* waitFor((at) => at.composer !== empty, "5 seconds"))) return false;
      const typed = (yield* read).composer;
      for (let attempt = 0; attempt < 2; attempt++) {
        yield* Effect.sleep("200 millis");
        terminal.write("\r");
        if (yield* waitFor((at) => at.loaded && at.composer !== typed, "3 seconds")) return true;
      }
      return false;
    },
  );

  return {
    read,
    exited: () => closed,
    submit,
    pressEscape: Effect.sync(() => terminal.write("\u001b")),
    waitFor,
  } satisfies CodexCloudTerminal;
});
