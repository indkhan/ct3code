# Contributing to CT3 Code

**CT3 Code** (`indkhan/ct3code`) is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code), not affiliated with or endorsed by T3 Tools, Inc.

The primary focus of this fork is **native cloud coding agent support** (Claude Code Cloud, Codex Cloud, and Antigravity Cloud — handoff, live streaming, model mirroring, and cloud delegation), along with CT3 Code branding, `indkhan/ct3code` releases, and the project site (`apps/marketing`, published to [indkhan.github.io/ct3code](https://indkhan.github.io/ct3code)).

## Where to file issues and PRs

- **Cloud agent features, CT3 Code packaging/releases, and fork-specific bugs**: Open an issue or pull request in [indkhan/ct3code](https://github.com/indkhan/ct3code/issues).
- **General upstream T3 Code issues**: Check whether the issue reproduces on upstream [pingdotgg/t3code](https://github.com/pingdotgg/t3code) first.

## Rules for a PR

<a id="one-problem"></a>

### One problem per PR

Fix one problem or add one focused improvement. Include every change it needs across contracts, server, clients, tests, and docs. Cleanup, refactors, and unrelated fixes belong in separate PRs.

<a id="verification"></a>

### Show that it works

Say what your change fixes or adds, how you verified it (`vp run check:changed`, targeted tests, and real-client verification), and what you observed.

UI changes need before and after screenshots (or a short video when the change is about motion or timing). Upload them to the PR; do not commit temporary screenshots or artifacts.

## Trademarks and branding

This repository is licensed under the [MIT License](./LICENSE), which covers **only the source code**, not T3 Tools, Inc.'s trademarks, name, wordmark, logos, or branding. Keep CT3 Code's own branding intact and keep it unmistakably clear that CT3 Code is an unofficial fork not affiliated with or endorsed by T3 Tools, Inc. See [TRADEMARK.md](./TRADEMARK.md).

## Setup

See the [development runbook](docs/operations/00_development.md#first-checkout).
