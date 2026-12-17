# Cloud execution for T3 Code: research findings (2026-12-14)

Repo: indkhan/ct3code @ d1b8acdb (local C:\codebases\ct3code matches GitHub main). Planning only, no code changed.

## 1. Vendor cloud hooks (as of Dec 14, 2026)

|           | Codex Cloud (ChatGPT plan)                                                            | Claude Code cloud (claude.ai plan)                                                        | Claude Managed Agents (API key)                     | Antigravity Remote Agents (AI Pro/Ultra)         | Gemini API Antigravity agent (API key)                                    |
| --------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------- |
| Create    | `codex exec --cloud [--env ID] --json "prompt"` (0.175+, `codex cloud` removed Dec 9) | `claude --cloud "task"` (clones pushed branch, or bundle incl. uncommitted tracked files) | `POST /v1/sessions` with github_repository resource | interactive only: `agy --remote-agent`, app, web | `POST /v1beta/interactions` agent=antigravity-preview, environment=remote |
| Stream    | JSONL from exec (shape unverified)                                                    | none public; UI link only                                                                 | SSE events                                          | TUI/app only                                     | SSE or poll                                                               |
| Follow-up | `codex exec resume <id> --cloud`                                                      | `claude -p "msg" --cloud <id>` (queue and exit)                                           | events.send user.message                            | interactive                                      | previous_interaction_id                                                   |
| Interrupt | not documented                                                                        | none public                                                                               | user.interrupt                                      | interactive                                      | :cancel                                                                   |
| Results   | branch/PR in ChatGPT UI; no CLI diff/apply                                            | pushed branch; `claude --teleport` pulls transcript+branch locally                        | agent pushes / PR via GitHub MCP                    | commit+push from Review panel                    | git push / files                                                          |
| Approvals | exec exits with error if cloud needs input                                            | n/a                                                                                       | tool_confirmation events                            | n/a                                              | n/a                                                                       |
| Auth      | ChatGPT login only (no API key)                                                       | claude.ai login only                                                                      | API key, beta header managed-agents-2026-04-01      | Google personal Pro/Ultra                        | Gemini API key                                                            |

Notes:

- Codex docs: "Handoff to a Codex cloud environment is not supported." Cloud tasks start fresh; plan goes in prompt or repo file.
- Claude CLI: local->cloud handoff of an existing terminal session is not possible; Desktop "Continue in cloud" carries a summary. Routines API (`/v1/claude_code/routines/<id>/fire`) is a research-preview trigger.
- Jules shuts down Dec 31, 2026. Do not build on it. Gemini CLI no longer serves consumer plans (since Jun 18, 2026).
- Alternatives: OpenAI Agents API (beta, API key, Codex harness), Agent SDK in own sandbox (E2B/Modal/Vercel), claude-code-action on GitHub Actions.
- Prior art: Terragon (open source, per-task sandboxes, branch per task, local takeover CLI), Conductor Cloud Workspaces (Vercel Sandbox), Omnara sandbox target, OpenCode Vercel Sandbox plugin.
- Common denominator for handoff: git. Local->cloud = push WIP branch (or Claude bundle) + summary prompt. Cloud->local = fetch agent branch into a worktree (+ teleport for Claude).

## 2. Where T3 Code changes (core)

- Providers: drivers in `apps/server/src/provider/builtInDrivers.ts`; interface `packages/provider-core/src/server/driver.ts` and `ProviderAdapter.ts` (`ProviderAdapterV2`: openSession, events stream, startTurn, steerTurn, interruptTurn, rollbackThread, canResumeAfterRestart...). Adapters: `orchestration-v2/Adapters/{Codex,Claude,Antigravity}AdapterV2.ts`. Recommended: new cloud drivers implementing ProviderAdapterV2 (codex-cloud, claude-cloud, antigravity-cloud) rather than a flag inside the local adapters.
- Capabilities: `OrchestrationV2ProviderCapabilities` (contracts/orchestrationV2.ts:487) needs execution location + honest flags (no checkpoints/rollback/steer/approvals/terminal for most cloud backends).
- New-session UI: `BranchToolbarEnvModeSelector.tsx` (Local / New worktree), `ThreadEnvMode` (contracts/environment.ts:62), `composerDraftStore.ts` (draft v9), `ProviderModelPicker.tsx`, `useComposerSelection.ts`, `useHandleNewThread.ts`; contract `thread.create` in orchestrationV2.ts, launched by `ThreadLaunchService.ts`.
- Handoff: two existing systems. (a) model/provider switch: `ProviderSwitchService.ts`, `ContextHandoffService.ts` (transcript summary only). (b) move thread to another machine: `peer/handoff/ThreadHandoff.ts` + `HandoffGit.ts` (git bundle of unpushed commits + working-tree snapshot, 50MB cap) + `HandoffImport.ts`; UI "Hand off > Continue on another machine…" (`threadActionMenu.logic.ts:444`, `ThreadHandoffDialog.tsx`, `ThreadHandoffBanner.tsx`); agent tool `t3_thread_handoff`. "Move to cloud" extends (b) with a provider_cloud destination.
- Orchestration prompt: `packages/provider-core/src/server/orchestrationInstructions.ts` (sections < 4KB each for Codex). Tools in `apps/server/src/mcp/toolkits/orchestrator/tools.ts` (`delegate_task`, `orchestrator_capabilities`, `t3_thread_handoff`), logic `OrchestratorMcpService.ts` delegateTask; target contract `OrchestratorMcpTarget` in contracts/orchestratorMcp.ts. Remote precedent: `peer/RemoteDelegation.ts` (delegate, followOnce polling, cancel) + `remoteChild` result. Add `location: local|cloud` + CloudDelegation service.
- Persistence: event-sourced `orchestration_v2_*` tables; thread fields in payload_json; cloud task id in `nativeThreadRef`; index migration like `141_PendingHandoffIndex.ts` for active cloud threads; status-sync worker like `PullRequestWatchReactor`.

## 3. Other places (non-obvious)

- Naming clash: "cloud" already means T3 Connect (`apps/server/src/cloud/`, `docs/internals/06_t3-connect.md`).
- `docs/internals/01_architecture.md` says execution stays where the workspace is: needs rewrite. faq.md "code goes from your machine" too.
- Restart recovery (`ProviderRuntimeRecoveryService`, `RestartContinuation`) must re-attach cloud tasks, not "continue".
- Idle compaction, keep-awake (`background/KeepAwake.ts`), concurrency limits (`DispatchModeLimit`, `managedLimits`).
- Checkpoints/revert/diff: diff comes from remote branch; revert rejected.
- Worktree/branch sync, PR watch/sync reactors (auto-link cloud PRs).
- Install detection (`ProviderInstallationGate`), auth (`ProviderAuthService`, `CodexChatGptAuth`, `ClaudeAuth`, `AntigravityAuth`), settings panels, managed policy (forbid sending code to vendor cloud), model catalogs.
- Usage/cost (`apps/server/src/usage/*` reads local transcripts; cloud has none).
- Sidebar badges, notifications, mobile (`apps/mobile`, `apps/mobile-nitro`), terminal/files hidden for cloud threads, approvals (cloud sandboxes = full access; subagent cannot exceed parent permission mode), attachments upload, MCP servers (localhost MCP unreachable from cloud).
- Other dispatch sources: load balancing, issue trackers, PR agent helpers, scheduled tasks/workflows/triage, outside-agent MCP.
- Evals for model-facing text (`evals/mcp-tool-use`), i18n, telemetry (no task ids).
- AGENTS.md: every surface, every provider needs a decision, Effect services, pure orchestration via outbox, wire changes in contracts, replay-fixture tests, "every way in needs a way out", dedicated drivers need maintainer sign-off upstream.

## 4. Round 2 (after Gyaati's answers, 2026-12-14 evening)

Decisions so far: subscriptions only (ChatGPT, Claude, Antigravity), no API keys. Cloud = third option in Local / New worktree selector. Same thread look. Sub-agents: agent may choose cloud with guidance, user can just tell it; no new mode. GitHub-only OK. Fork only, but built to full quality, and phone control (T3 mobile) must work. .env forwarding wanted, per-project toggle default ON.

### What each vendor's own app vs CLI can do (subscription)

|                                                                                                                                                                                                                                                                                      | Codex (ChatGPT plan)                                        | Claude Code (claude.ai plan)                                                                                        | Antigravity (AI Pro/Ultra personal)                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Own app/web/mobile                                                                                                                                                                                                                                                                   | Full: "Work in > Cloud", live, follow-ups, diff, PR         | Full: Desktop env selector "Cloud", "Continue in cloud" (summary), live, steer, stop, diff, PR, auto-fix            | Full: runtime selector "Remote", web, review pane, terminal, swarm |
| CLI live stream                                                                                                                                                                                                                                                                      | Yes: `codex --cloud` TUI; `codex exec --cloud --json` JSONL | No. `claude --cloud "task"` creates and exits. Attach to existing session is gated ("not enabled for your account") | Interactive TUI only: `agy --remote-agent`                         |
| CLI stop                                                                                                                                                                                                                                                                             | Ctrl+C -> `turn/interrupt` (SIGTERM gap, issue #67582)      | No                                                                                                                  | In TUI only                                                        |
| CLI follow-up                                                                                                                                                                                                                                                                        | `codex exec resume <id> --cloud`                            | `claude -p "msg" --cloud <id>` (queues, exits)                                                                      | TUI only                                                           |
| Headless/ACP for cloud                                                                                                                                                                                                                                                               | exec --cloud (approvals -> exits)                           | no                                                                                                                  | no (`--print` unsupported remotely; `agy acp` has no remote flag)  |
| Cloud->local                                                                                                                                                                                                                                                                         | branch/PR; no CLI apply since 0.175                         | `claude --teleport <id>` (transcript + branch)                                                                      | Review pane push; Clone from Remote                                |
| Local->cloud                                                                                                                                                                                                                                                                         | not supported ("Handoff to cloud not supported")            | Desktop only, summary                                                                                               | not documented                                                     |
| Env/secrets                                                                                                                                                                                                                                                                          | env vars, HTTP secrets (UI)                                 | env vars (.env format), network secrets (UI)                                                                        | env vars, network secrets, .agents/environment.json                |
| Sources: learn.chatgpt.com/docs/changelog, github.com/openai/codex/issues/67582, code.claude.com/docs/en/claude-code-on-the-web.md, cli-reference.md, desktop.md, cloud-environments.md, antigravity.google/docs/remote-agents.md, /docs/cli/headless.md, /docs/ide/extensions/acp/. |
| Forum reply (not confirmed official): headless agy orchestration on subscription is supported; extracting OAuth tokens / calling backend endpoints is not.                                                                                                                           |
| Prior art: github.com/harsipsum/t3code/pull/1 "provider cloud threads for Claude Code cloud and Codex Cloud" (could not read; fetch rate-limited).                                                                                                                                   |

## 5. Laptop tests (Dec 14, via Remote Control on Gyaati's Windows laptop)

- Versions: codex-cli 0.177.1 (ChatGPT login), Claude Code 2.1.345 (claude.ai pro), agy 1.5.30 at %USERPROFILE%\.gemini\bin\agy.exe (not on PATH).
- Codex: `codex exec --cloud --json` works non-interactively, auto-picks an environment (`--env <ENV_ID>` to choose). Events: thread.started{thread_id}, turn.started, item.completed{item.type=agent_message, phase commentary|final_answer}, turn.completed{usage zeros}. Per completed message, not token stream. `codex exec resume <id> --cloud --json` follow-up works and returns reply. No branch flag; ran on branch `work` at d1b8acdb (= local HEAD = origin/main). No env/secret CLI.
- Claude: `claude --cloud "task"` requires an interactive terminal (PTY): "Error: --cloud requires an interactive terminal". In a PTY it prints "Created cloud session", View URL, "Resume with: claude --teleport <id>". `claude -p "msg" --cloud <id> --output-format json` -> {ok, session_id, url}, no reply text; stream-json unsupported. No env CLI.
- Antigravity: `agy -p ... --remote-agent` -> "error: --remote-agent does not support --print yet". No remote/project/env subcommands. `agy acp` has no remote flag.
- No vendor exposes env var/secret management via CLI or public API (Codex community confirms dashboard-only).
- Test sessions: Codex thread ‹codex thread›, Claude ‹claude session›.

## 6. Branch tests (Dec 14, temp branch claude/project-thread-x8a12o, since deleted)

- Codex cloud ALWAYS starts on repo default branch (branch named `work` at main), local or pushed branch ignored. No unpushed/uncommitted/untracked state. Prompt preamble `git fetch origin <b> && git checkout -b <b> FETCH_HEAD` works (plain `git checkout <b>` fails). Agent has git/network to GitHub.
- Claude cloud (PTY) starts from pushed commit of current branch, works on its own new claude/* branch, pushed result within ~60s. No uncommitted/untracked. CCR_FORCE_BUNDLE fails for ct3code: 134.1MB > 100MB limit.
- agy --remote-agent in PTY: auto sign-in, then first-run theme picker + ToS/data-use screen (data sharing ticked by default) - not accepted, user must do once. Status line "remote · CLI Project (indkhan) · Gemini 4 Neon". Full-screen TUI output.
- Leftover: branch claude/git-state-report-push-ezeitd on indkhan/ct3code (Claude-created). Test cloud sessions: Codex ‹codex thread›, ‹codex thread›, ‹codex thread›, ‹codex thread›; Claude ‹claude session›, ‹claude session›.

## 7. Community prior art: harsipsum/t3code PR #1 (Oct 2026)

- New package `packages/cloud-acp`: an ACP agent run as `t3 cloud-acp claude|codex`, added as a "Local ACP command" provider. Plus docs/user/cloud-threads.md.
- Claude backend uses the session API the CLI/claude.ai use: GET /v1/code/sessions, /v1/code/sessions/{id}/events, /events/stream (SSE), POST events (user message, control_request interrupt), GET /v1/environment_providers, POST /v1/sessions with session_context.sources[git_repository url+revision] and environment_id. Header anthropic-beta ccr-byoc-2025-07-29. Token read fresh from ~/.claude/.credentials.json or macOS keychain, needs scope user:sessions:claude_code. Anthropic's self-hosted-environments-testing doc documents this auth pattern and ccr-byoc beta for environment endpoints, but not the session stream endpoints.
- Codex backend used removed `codex cloud` commands (polling every 10s, no follow-ups) - obsolete; use `codex exec --cloud`.
- Decision pending (card): use Claude session API with CLI fallback (recommended) vs documented CLI only.

## 8. Antigravity + network tests (Dec 14)

- agy first-run done (theme terminal, data-sharing UNTICKED, ToS accepted). Remote runs in "CLI Project (indkhan)", Gemini 4 Neon, Auto mode default (no approvals).
- Remote agent starts in /home/antigravity with NO repo. `git clone` + `git fetch origin <b> && git checkout -b x FETCH_HEAD` works.
- Resume: `agy --remote-agent --conversation=<id>` shows history, follow-ups work; cloud keeps running after /exit. Esc cancels only during "esc to cancel".
- PTY output needs a headless terminal emulator (xterm) to read; turn end = footer "esc to cancel" -> "? for shortcuts" and task counter gone. Tool calls collapsed; no local transcript. Stopgap only.
- Network: Codex default env blocks app.t3.codes and example.com (403 via proxy), allows api.github.com -> must allow T3 host once. Antigravity: open internet. Claude: answer only on page ‹claude session›; docs say default Limited allowlist -> expect one-time allowance.
- Decided: Claude = documented CLI only.
- All test branches deleted.

## 9. Env delivery DECIDED: encrypted through GitHub (Dec 14, card)

- No CLI/API for Codex or Claude cloud network settings (checked Codex CLI + app-server schema, Claude docs: `/remote-env` only picks an env).
- Codex default env (tested): api.github.com, raw.githubusercontent.com, registry.npmjs.org = 200; app.t3.codes, gist.githubusercontent.com, objects.githubusercontent.com, workers.dev, ts.net = 403. GH_TOKEN present in the VM.
- Claude: GitHub proxy serves git + API only for attached repos, so a gist API call may 403 there. Antigravity: open internet (app.t3.codes 200).
- Design: laptop encrypts env tarball (pure Node `crypto` aes-256-cbc + pbkdf2-sha256, fresh key; no local `openssl.exe` needed) -> pushes orphan commit to hidden ref `refs/t3code/env/<id>` on the fork -> key in opening message -> agent `git fetch` + `openssl enc -d` + `tar -xf -` + reply "env ok" -> T3 deletes ref (10 min max). Verified end-to-end on Codex Cloud (Dec 14; `codex exec --cloud --json -` must close/pipe stdin). Fallback: one-time settings card.
- Finalized implementation decisions (Dec 14):
  - `.env` forwarding ON by default; public-repo note lives on Project settings page only (not in main thread or cloud selector).
  - Cloud drivers are hidden child drivers (`parentDriver` + `executionLocation: "provider-cloud"`) reusing local CLI/auth/settings.
  - Claude live view: embedded `claude.ai` panel on Desktop, status card + "Open on claude.ai" link on Web/Mobile; branch-push detection + manual "Refresh / Mark done" button.
  - Antigravity live view: T3's live terminal panel (`TerminalManager` PTY) on all surfaces.
  - Honest Stop behavior on Windows + auto-cleanup of `t3code/cloud/<id>` branches on settle/archive/bring-back.
- Alternative if hidden refs misbehave: secret gist read via api.github.com (works on Codex; unverified on Claude).
