# Provider cloud threads

Normally agents run on the machine hosting CT3 Code. With Codex, Claude Code, or Antigravity, a
thread can instead run on that provider's own cloud, using the same subscription sign-in you already
have in CT3 Code. Your host starts the session and picks up the result when it is online.

This is different from [remote access / T3 Connect](./remote-access.md): remote access moves your
_control_ between devices. A provider-cloud thread moves the _agent_'s work onto the provider's
machines.

## Start a cloud thread

In the workspace selector under the composer (Current checkout / New worktree), choose **Cloud**,
then the provider — Codex, Claude Code, or Antigravity. The model picker then lists only that
cloud's models. Sending pushes a snapshot of your checkout to a temporary `t3code/cloud/…` branch
on your remote and starts the cloud session from it; the thread keeps its place in your sidebar with
a cloud badge.

## Move a running thread to the cloud

Open the thread's Git panel and choose **Move to \<provider\> cloud**. It starts a cloud session on
the thread's current provider from the thread as it stands — including uncommitted work, which is
committed to the temporary branch first — with a summary of the conversation so far.

## Bring the work back

- **Bring back** fetches the cloud branch into a local worktree and switches the thread back to
  this machine.
- **Open PR** opens your host's new-pull-request page for the cloud branch.
- **Refresh / Mark done** (Claude Code and Antigravity) checks for the pushed result, or ends the
  turn when it needs no more code.

Cloud threads have no local checkpoints, so checkpoint rollback is not available for them.

## What each cloud supports

- **Codex cloud** runs fully inside CT3 Code's chat: live replies, follow-ups, Stop, bring back, and PRs.
- **Claude Code cloud** starts from your pushed branch. Live progress is on claude.ai (**Open on
  claude.ai** in the thread). Claude Code gives CT3 Code no way to read its written reply, so when
  the work lands CT3 Code posts the pushed commits and diffstat in the thread; the full answer stays
  on claude.ai.
- **Antigravity remote** starts with a fresh clone of your repository. Live progress is in CT3
  Code's terminal panel (**Open live terminal** in the thread). When the terminal returns to its
  prompt, CT3 Code posts the agent's reply in the thread and finishes the turn, so a turn with no
  code needs no **Mark done**.

If CT3 Code restarts while a cloud task is running, the task keeps running and CT3 Code picks the
turn back up when it starts again.

An agent you delegate to can also run in the cloud when you ask it to.

## `.env` files

New cloud sessions can receive your project's `.env` files automatically. CT3 Code encrypts them on
your host and passes them through a temporary ref on your remote; the cloud session decrypts them at
startup, and the ref is deleted as soon as it confirms receipt (or after 10 minutes). Keys and
certificates are never sent, and each cloud thread lists the files it received.

Forwarding is on by default and can be turned off per project in **Settings → Threads → Cloud
sessions** (or in `t3.json`). On a public repository, the encrypted blob is visible to anyone who
can fetch that temporary ref until it is deleted — turn forwarding off for projects that should not
expose it.
