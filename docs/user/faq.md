# FAQ

## What is CT3 Code?

**CT3 Code** (`indkhan/ct3code`) is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code), not affiliated with or endorsed by T3 Tools, Inc. It builds on upstream T3 Code's local-agent control plane to add **native cloud coding agent support** (Claude Code Cloud, Codex Cloud, and Antigravity Cloud)—so you can start, monitor, hand off local work to, and bring back cloud agent sessions alongside your local threads.

All CT3 Code releases are published at **[github.com/indkhan/ct3code/releases](https://github.com/indkhan/ct3code/releases)** and the project website is **[indkhan.github.io/ct3code](https://indkhan.github.io/ct3code)**.

## Is CT3 Code a harness?

No. A harness turns an LLM into an agent (tools, execution loop, and results)—like Claude Code's Agent SDK or Codex App Server. CT3 Code drives those harnesses (locally and in provider clouds) through one fast interface; it does not work without at least one installed or connected agent.

Bring your own: Claude Code, Codex, Grok Build, OpenCode, Google Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, or any [ACP agent](./providers-acp.md). See [Provider setup](./install.md#providers) and [Provider cloud threads](./provider-cloud.md).

## Why use CT3 Code instead of Claude Code or the Codex app?

- **Local + cloud in one place**: Start threads locally or on **Codex Cloud**, **Claude Code Cloud**, and **Antigravity Cloud**, hand off running work with uncommitted edits, and bring finished branches straight back into local worktrees ([Provider cloud threads](./provider-cloud.md)).
- **Bring your own subscription**: Use Claude, Codex, Antigravity, and every other agent you already have installed in one place.
- **Remote-first**: Run `t3 up` on any box and drive it from anywhere.
- **Open source (MIT)**: Fork the source code under your own branding if you ever want something different.

## Can I use CT3 Code with my Claude Code subscription?

Yes.

## How much does CT3 Code cost?

Nothing. You pay your own model/agent providers. T3 Connect is free for up to 3 connected host machines per account (phones and browsers don't count). You can also self-host or use LAN/Tailscale.

## Can I fork or redistribute CT3 Code?

Yes, for the source code. The [MIT License](https://github.com/indkhan/ct3code/blob/main/LICENSE) covers source code only—not T3 Tools, Inc.'s trademarks, name, wordmark, logos, or icons (such as **T3 Code** and **T3 Connect**). Any public fork or build must use its own branding and clearly state that it is unofficial and not affiliated with T3 Tools, Inc. See [TRADEMARK.md](https://github.com/indkhan/ct3code/blob/main/TRADEMARK.md).

## Can I connect more than 3 machines with T3 Connect?

Yes. Link a paid T3 Chat account from your account menu → **T3 Chat → Link T3 Chat**: T3 Chat Pro raises the limit to 10 machines, and Premier raises it to 100. See [More machines with T3 Chat](./remote-access.md#more-machines-with-t3-chat).

## Why is my Claude 5-hour limit draining so fast?

Since v0.1.7 upstream, Claude drains your 5-hour limit at the same rate as Claude Code directly (an earlier Anthropic Agent SDK discrepancy has been resolved). If you still see it, [update CT3 Code](./updating.md) on the machine running your agents.

## How do I use CT3 Code remotely?

Your agents run wherever the CT3 Code server runs (desktop, server, or VPS)—or in your provider's cloud for [provider-cloud threads](./provider-cloud.md). Run `t3 up` on your host machine and connect via T3 Connect, LAN, or Tailscale. See [Remote access](./remote-access.md).

## How do I use CT3 Code on my phone?

Connect a mobile client to your computer with T3 Connect or a pairing link. The phone is a remote control—your host computer runs the local agents and must stay on (while cloud threads continue in your provider's cloud). See [Remote access](./remote-access.md).

## Why does T3 Connect keep disconnecting?

Open **Settings → Environments**, select the machine, and choose **Details**—the first failed check identifies the cause. See [T3 Connect troubleshooting](./t3-connect-troubleshooting.md). Tailscale also works great as a direct fallback.

## Will I get banned for using my subscription?

No. CT3 Code stays within the TOS of Claude Code, Codex, Google Antigravity, Grok Build, and official ACP bindings.

## Can I add a bunch of accounts for one provider?

CT3 Code intentionally does not include an automatic multi-account switcher to avoid risking provider TOS bans. Adding a separate work/personal account is supported ([Codex](./providers-codex.md#use-multiple-accounts), [Claude](./providers-claude.md#multiple-accounts-and-presets)). For larger pools managed externally (e.g. via [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)), CT3 Code can display pooled limits under Usage ([Connect a hub](./usage.md#connect-a-cliproxyapi-hub)).

## Can I use an API key or OpenRouter instead of a subscription?

Yes. Add another provider instance in **Settings → Providers** with its own environment variables and endpoint (your subscription setup stays untouched). See [OpenRouter for Claude](./providers-claude.md#openrouter-and-local-routers) and [Providers](./install.md#providers).

## Does CT3 Code support local models?

No. CT3 Code focuses on frontier coding agents.

## Does my code go to CT3 Code servers?

No. Code and prompts go directly from your machine to your chosen provider. With T3 Connect, traffic travels over a Cloudflare tunnel (`cloudflared` on your machine); the relay coordinates the link without proxying your HTTP/WebSocket sessions.

The exception is opt-in: a [provider-cloud thread](./provider-cloud.md) sends a pushed branch snapshot to your provider's cloud (Codex, Claude Code, or Antigravity) instead of running on your machine.

By default, CT3 Code sends usage events with hashed IDs, provider and model names, token counts and timings. A custom model name is replaced by a label. Connection diagnostics are also on. Choose **Off**, **Minimal** or **Full** in **Settings → General → Privacy & telemetry** in the web or desktop app, or set `T3CODE_TELEMETRY_ENABLED=false` or `DO_NOT_TRACK=1` on the host. The mobile app's own crash reports and connection traces have separate switches in **Settings → About CT3 Code → Diagnostics**. See [Product usage data](./telemetry.md).

## Worktrees are eating my disk. How do I clean them up?

Enable automatic cleanup in **Settings → Worktrees → Cleanup**, or run **Delete now** in **Settings → Maintenance → Cleanup**. See [Storage cleanup](./project-settings.md#storage-cleanup).

## Is there voice input?

Yes—on-device speech on iOS, Android, and macOS 26+ desktop, or via a paired environment on web/desktop/mobile. See [Voice input](./voice-input.md).

## Does it work on Windows, Mac, and Linux?

Yes, all three (desktop app and CLI). Note: there is no standalone `t3` binary for Intel Macs (use the desktop app there), and Windows users can also run agents inside WSL. See [Install](./install.md).

## Why is my provider not showing up?

Usually the provider CLI is not installed, not signed in, or not on the `PATH` of the **server machine** (especially with version managers). Authenticate on the server machine first (e.g. `codex login` or `claude auth login`) and set **Binary path** in **Settings → Providers** if needed.
