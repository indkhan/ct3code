<h1 align="center">CT3 Code</h1>

<p align="center">Unofficial fork of T3 Code with native cloud coding agent support (Claude Code Cloud, Codex Cloud, and Antigravity Cloud).</p>

<p align="center">
  <a href="https://github.com/indkhan/ct3code/releases"><strong>Releases</strong></a> ·
  <a href="https://indkhan.github.io/ct3code"><strong>Website</strong></a> ·
  <a href="./docs/user/provider-cloud.md">Cloud Agents</a> ·
  <a href="./docs/README.md">Docs</a>
</p>

> **Unofficial Fork Notice:** **CT3 Code** is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code) maintained by [`indkhan`](https://github.com/indkhan/ct3code). It is **not** affiliated with, endorsed by, or maintained by T3 Tools, Inc. See [TRADEMARK.md](./TRADEMARK.md) for T3 Tools, Inc.'s trademark policy.

CT3 Code runs coding agents on your machine **and** in your providers' clouds from one fast interface. Start a thread locally at your desk, hand off a running task (with uncommitted edits) to the cloud, monitor progress from CT3 Code without opening separate provider web apps, and bring the resulting branch straight back to a local worktree.

It supports **Claude Code** (local & cloud), **Codex** (local & cloud), **Antigravity** (local & remote/cloud), OpenCode, Grok Build, Kiro, Pi, Muse Code, fx, GitHub Copilot, and any [ACP](./docs/user/providers-acp.md) agent.

## Why this fork exists

Upstream T3 Code focuses primarily on running local agent CLIs on your host machine. **CT3 Code** builds on that MIT-licensed foundation to add **first-class native cloud coding agent support** right alongside your local agents:

- **Start directly in the cloud**: Pick **Cloud** in the workspace selector under the composer and choose **Codex**, **Claude Code**, or **Antigravity** to launch a cloud session from a pushed snapshot of your checkout.
- **Hand off running local work**: Move an active local thread (including uncommitted work and conversation summary) to **Claude Code Cloud**, **Codex Cloud**, or **Antigravity Cloud** from the thread's Git panel.
- **Monitor & bring back in one place**: Follow cloud runs inside CT3 Code, fetch completed cloud branches back into local worktrees with **Bring back**, or open a pull request directly—without juggling separate provider web apps.

See the **[Provider Cloud Threads guide](./docs/user/provider-cloud.md)** for full details on what each cloud provider supports, `.env` forwarding, and cloud subagent delegation.

## Releases & Website

- **Desktop & CLI Releases:** Published exclusively on **[github.com/indkhan/ct3code/releases](https://github.com/indkhan/ct3code/releases)** (not upstream `pingdotgg/t3code`).
- **Project Website:** **[indkhan.github.io/ct3code](https://indkhan.github.io/ct3code)**

> **Note:** Upstream channels (`t3.codes`, `t3.codes/install.sh`, `t3.codes/download`, `brew install --cask t3-code`, `winget install T3Tools.T3Code`, `npx t3@latest`, the T3 Code App Store / Google Play apps, and `pingdotgg/t3code/releases`) distribute **upstream T3 Code**, not CT3 Code.

## What you get

- **Native cloud coding agents.** Start, monitor, hand off local threads (including uncommitted changes), and bring back branches from **Claude Code Cloud**, **Codex Cloud**, and **Antigravity Cloud** directly inside CT3 Code ([Provider cloud threads](./docs/user/provider-cloud.md)).
- **Your subscriptions.** CT3 Code does not resell tokens. It drives the local and cloud agent accounts you are already signed in to.
- **Every agent in one place.** Change models in the middle of a thread. Let Claude hand a task to Codex, or delegate subagents locally or to the cloud.
- **Desktop, web, and remote ready.** Run agents on your machine or a headless host and connect over your local network or Tailscale ([Remote access](./docs/user/remote-access.md)).
- **Git built in.** Each thread can work in its own worktree. Review the diff, then commit, push, and open a pull request with one button.
- **Fast.** Performance is a core priority inherited from the upstream architecture.
- **Open.** Source code is MIT licensed under the terms of [LICENSE](./LICENSE) and [TRADEMARK.md](./TRADEMARK.md).

## Install

### Desktop app & CLI releases

Download the latest **CT3 Code** desktop installers (macOS, Windows, Linux) and standalone CLI archives from **[github.com/indkhan/ct3code/releases](https://github.com/indkhan/ct3code/releases)** or via **[indkhan.github.io/ct3code](https://indkhan.github.io/ct3code)**.

> Do not use upstream `t3.codes` installers or upstream package-manager formulas (`brew install --cask t3-code`, `winget install T3Tools.T3Code`, `npx t3@latest`) if you want CT3 Code—those install upstream T3 Code.

### Build from source

Build CT3 Code directly from this repository using `vp` (see the [development runbook](./docs/operations/00_development.md#first-checkout) for prerequisites):

```bash
git clone https://github.com/indkhan/ct3code.git
cd ct3code
vp i
vp run dev
```

For desktop installers from source:

```bash
vp run dist:desktop:dmg     # macOS
vp run dist:desktop:linux   # Linux
vp run dist:desktop:win     # Windows
```

### Sign in to an agent

CT3 Code needs at least one agent installed and signed in on your machine (or connected cloud provider account). For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`, or sign in to [Antigravity](./docs/user/providers-antigravity.md).

[Provider setup](./docs/user/install.md#providers) has the steps for each agent, and [Provider cloud threads](./docs/user/provider-cloud.md) covers cloud execution setup.

## Documentation

- **[Provider cloud threads (Claude, Codex, Antigravity)](./docs/user/provider-cloud.md)**
- [Install and first run](./docs/user/install.md)
- [Remote access from another machine or phone](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Contributing

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Report CT3 Code issues and feature requests on [GitHub Issues](https://github.com/indkhan/ct3code/issues).
- Build from source with the [development runbook](./docs/operations/00_development.md#first-checkout). The [architecture overview](./docs/internals/01_architecture.md) explains how it works.

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Attribution & Trademarks

**CT3 Code** is an unofficial fork based on the open-source [T3 Code](https://github.com/pingdotgg/t3code) project by T3 Tools, Inc. CT3 Code is not affiliated with, endorsed by, or sponsored by T3 Tools, Inc.

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress, including the **T3 Code**, **T3 Connect**, and **T3 Tools** names, wordmarks, logos, and application icons. If you fork or redistribute this repository, you must follow [TRADEMARK.md](./TRADEMARK.md).
