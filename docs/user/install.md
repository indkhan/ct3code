# Install CT3 Code

> **Unofficial Fork Releases:** **CT3 Code** is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code) (not affiliated with or endorsed by T3 Tools, Inc.). Download CT3 Code installers and CLI archives exclusively from **[github.com/indkhan/ct3code/releases](https://github.com/indkhan/ct3code/releases)** or visit **[indkhan.github.io/ct3code](https://indkhan.github.io/ct3code)**.
>
> Upstream `t3.codes` installers, `npx t3@latest`, Homebrew/Winget/Scoop/AUR packages, and `pingdotgg/t3code/releases` install **upstream T3 Code**, not CT3 Code.

CT3 Code runs coding agents on your computer (or server) and in your providers' clouds, letting you control them from the desktop app, web app, or mobile app. Install CT3 Code on the machine where your agents will run first.

## Requirements

You need at least one installed, authenticated coding agent (provider) before starting a thread. You can launch CT3 Code first and set up providers from the [Welcome page](./welcome-page.md) or **Settings → Providers**.

## Desktop app

Download the installer for your platform from **[github.com/indkhan/ct3code/releases](https://github.com/indkhan/ct3code/releases)** (or **[indkhan.github.io/ct3code](https://indkhan.github.io/ct3code)**):

- **macOS**: Open the `.dmg` and drag **CT3 Code** into Applications.
- **Windows**: Run the `.exe` installer.
- **Ubuntu and Debian**: Install the `.deb` package (`sudo apt install ./CT3-Code-*.deb` or the release filename).
- **Linux AppImage**: Make the file executable and run it directly (`chmod +x ./*.AppImage && ./*.AppImage`). Extracted copies cannot update themselves.

### The `t3` command

The desktop app bundles the `t3` CLI and sets it up on first launch (manage anytime under **Settings → About → t3 command**). Use **Add to PATH** if needed, then open a new terminal.

- **Open a folder in the running desktop app**: Run `t3 app` (or `t3 app ../my-project`) from a terminal, or drag folders from your file manager onto the desktop sidebar.

### Windows Subsystem for Linux

Select a WSL distro in **Settings → Sharing & access** to run agents and projects inside WSL (install provider CLIs inside that distro). CT3 Code manages its own server runtime inside WSL automatically. With **WSL only** on, the `t3` command installs inside that distro, where it uses the same server and data as the app.

## Command line (`t3`)

Download the standalone CLI archive for your OS/architecture from **[github.com/indkhan/ct3code/releases](https://github.com/indkhan/ct3code/releases)** (or use the `t3` command bundled by the CT3 Code desktop app), or build from source.

| Task                          | Command                                                                 |
| ----------------------------- | ----------------------------------------------------------------------- |
| Start server and open web app | `t3` (or `t3 ./my-project`)                                             |
| Start server without browser  | `t3 serve`                                                              |
| Set up remote access          | `t3 up` ([Remote access](./remote-access.md))                           |
| Run in the background         | `t3 service install` ([Background service](./background-service.md))    |
| Update                        | `t3 update`                                                             |
| Reclaim database space        | `t3 doctor` ([Details](./background-service.md#reclaim-database-space)) |
| Uninstall                     | `t3 uninstall`                                                          |

If `t3` reports a server is already running, connect with `t3 pair` or pass a separate `--base-dir`. Run `t3 --help` for all commands.

## Build from source

Build CT3 Code from source with `vp` (see the [development runbook](../operations/00_development.md#first-checkout)):

```bash
git clone https://github.com/indkhan/ct3code.git
cd ct3code && vp i && vp run build:desktop
node apps/server/dist/bin.mjs
```

To package desktop installers locally, run `vp run dist:desktop:dmg`, `vp run dist:desktop:linux`, or `vp run dist:desktop:win`.

## Providers

Open **Settings → Providers**, select the environment, and enable the providers you use. Installation and sign-in always happen on the **environment's machine**. The mobile app lists each account once for all your environments: tap one, then an environment, to turn it on, sign in, or change its settings and environment variables. **Add provider** adds another account or provider to the environments you choose. If Codex, Claude or Antigravity is missing on an environment, you can install it there as you sign in. The same page updates a provider that is behind, or shows the command to run when T3 Code can't update that installation.

| Provider           | Install and authenticate                                                                                                                | Guide                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Codex**          | **Set up** on the Welcome page installs [Codex CLI](https://developers.openai.com/codex/cli) and signs in, or run `codex login`.        | [Codex](./providers-codex.md)             |
| **Claude**         | **Set up** on the Welcome page installs [Claude Code](https://claude.com/product/claude-code) and signs in, or run `claude auth login`. | [Claude](./providers-claude.md)           |
| **Grok Build**     | Enable Grok Build and sign in in Settings, or set `CURSOR_API_KEY`.                                                                     | [Grok Build](./providers-grok.md)         |
| **Antigravity**    | **Set up** on the Welcome page installs Google's CLI (or the managed runtime) and signs in with Google.                                 | [Antigravity](./providers-antigravity.md) |
| **OpenCode**       | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                                  | [OpenCode](./providers-opencode.md)       |
| **Kiro**           | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                                | [Kiro](./providers-kiro.md)               |
| **Pi**             | Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                                                               | [Pi](./providers-pi.md)                   |
| **Muse Code**      | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                                           | [Muse Code](./providers-muse.md)          |
| **fx**             | Install [fx](https://fx.sh) and run `fx login`.                                                                                         | [fx](./providers-fx.md)                   |
| **GitHub Copilot** | Install the [Copilot CLI](./providers-copilot.md) (`npm install -g @github/copilot`), then sign in from the Welcome page or Settings.   | [GitHub Copilot](./providers-copilot.md)  |
| **ACP Registry**   | Add other agents in **Settings → Providers → Add provider → More agents**.                                                              | [ACP](./providers-acp.md)                 |

- **Cloud agents**: Once signed in to **Codex**, **Claude Code**, or **Antigravity**, you can also run threads in the cloud—see [Provider cloud threads](./provider-cloud.md).
- **Command**: If a CLI isn't on the server's `PATH` (common with version managers), set **Command** in the provider's settings.
- **Updates**: Select an outdated provider and click **Update** (supports Homebrew, mise `latest`, npm/pnpm/Yarn/Bun/Volta/Vite+, or the CLI's own updater; update Nix, Chocolatey, or pinned mise installs manually).
- **Multiple instances**: Add extra provider instances for separate accounts, API keys, or custom endpoints (mark secret env vars as sensitive).

### Provider check timeouts

If a working CLI times out during CT3 Code's readiness check, increase its probe deadline (in milliseconds) in the server's environment (or systemd override / `service.env`) and restart:

```bash
T3CODE_CODEX_PROBE_TIMEOUT_MS=60000 T3CODE_CLAUDE_PROBE_TIMEOUT_MS=60000 t3 serve
```

| Provider       | Environment variable                   |
| -------------- | -------------------------------------- |
| Codex          | `T3CODE_CODEX_PROBE_TIMEOUT_MS`        |
| Claude         | `T3CODE_CLAUDE_PROBE_TIMEOUT_MS`       |
| Grok Build     | `T3CODE_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity    | `T3CODE_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Kiro           | `T3CODE_KIRO_PROBE_TIMEOUT_MS`         |
| fx             | `T3CODE_FX_PROBE_TIMEOUT_MS`           |
| Pi             | `T3CODE_PI_PROBE_TIMEOUT_MS`           |
| Muse Code      | `T3CODE_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode       | `T3CODE_OPENCODE_PROBE_TIMEOUT_MS`     |
| GitHub Copilot | `T3CODE_COPILOT_PROBE_TIMEOUT_MS`      |
| ACP Registry   | `T3CODE_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

## Next steps

- [Provider cloud threads](./provider-cloud.md): start, monitor, and bring back cloud agent sessions.
- [User guide index](./README.md): overview of how CT3 Code works.
- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): control when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
- [Updating CT3 Code](./updating.md): keep apps, servers, and providers up to date.
