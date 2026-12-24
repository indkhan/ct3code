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

## Continue a thread in the cloud

Choose **Continue in cloud** in the thread's header, its menu in the sidebar, or the command palette.
The thread carries on in its current provider's cloud with everything it has: your code including
uncommitted edits, and the whole conversation with its subagents' results and unmerged code. The
history travels encrypted, the same way as [`.env` files](#env-files).

- If the agent is working, CT3 Code stops it first and the cloud session picks up where it left off.
  CT3 Code checks that it can push to your remote before it stops anything.
- If subagents are still working, you choose: **Wait for them**, and the thread moves with their
  results once they finish, or **Stop and continue now**.

## Switch providers in the cloud

Pick another provider's cloud model in a cloud thread and send. A new session starts on that
provider from the latest pushed code, with the whole conversation. It cannot see edits the previous
provider never pushed, so CT3 Code warns you when the last turn pushed nothing.

A cloud session keeps the model and effort it started with. If you pick another one, your next
message starts a new session the same way: same branch, whole conversation.

## Bring the work back

- **Bring back from cloud** is in the same places as **Continue in cloud**. It fetches the cloud
  branch into a local worktree and switches the thread back to this machine. It works without new
  commits too; CT3 Code then tells you that anything the cloud did not push stays in its session.
- **Open PR** opens your host's new-pull-request page for the cloud branch.
- **Refresh / Mark done** (Claude Code and Antigravity) checks for the pushed result, or ends the
  turn when it needs no more code.

Cloud threads have no local checkpoints, so checkpoint rollback is not available for them.

## Use the T3 Code app on your phone

The regular T3 Code app works with cloud threads while the computer running CT3 Code is on. You can
read them, reply, steer or stop a running one, and ask a local agent to start cloud subagents. The
app has no cloud buttons, so use these instead:

- **Continue in the cloud:** open the thread's menu, choose the option to continue on another
  machine, and pick the cloud. A running turn finishes first, then the thread moves. You can also ask
  the agent to move the thread and accept its card.
- **Bring it back:** use the same option on the cloud thread and pick **This computer**.
- **Start in the cloud:** pick a cloud provider's model for a new thread. It starts from your last
  commit, whatever workspace is selected.

## What each cloud supports

- **Codex cloud** runs fully inside CT3 Code's chat: live replies, follow-ups, Stop, bring back, and
  PRs. You pick its model but not its effort, which Codex sets itself.
- **Claude Code cloud** starts from your pushed branch. Its replies, commands, and finish status
  appear in the chat every few seconds; **Open on claude.ai** shows the same session there. **Stop**
  sends the agent a message asking it to stop, which it follows at its next step. Reading replies uses
  a small amount of your Claude plan on the Haiku model. To let it push, install the
  [Claude GitHub app](https://github.com/apps/claude) on the repository.
- **Antigravity remote** starts with a fresh clone of your repository. Live progress is in CT3
  Code's terminal panel (**Open live terminal** in the thread). When the terminal returns to its
  prompt, CT3 Code posts the agent's reply in the thread and finishes the turn, so a turn with no
  code needs no **Mark done**.

Claude Code and Antigravity ask whether you trust a project the first time they start a session from
it. The question appears in the chat, and the session starts once you answer.

If CT3 Code restarts while a cloud task is running, the task keeps running. CT3 Code picks the turn
back up when it starts again and shows the answer when it is ready.

An agent you delegate to can also run in the cloud when you ask it to. See
[Subagents](./subagents.md).

## `.env` files

New cloud sessions can receive your project's `.env` files automatically. CT3 Code encrypts them on
your host and passes them through a temporary ref on your remote; the cloud session decrypts them at
startup, and the ref is deleted as soon as it confirms receipt (or after 10 minutes). Templates such
as `.env.example` travel with your code instead. Keys and
certificates are never sent, and each cloud thread lists the files it received.

Forwarding is on by default and can be turned off per project in **Settings → Threads → Cloud
sessions** (or in `t3.json`). On a public repository, the encrypted blob is visible to anyone who
can fetch that temporary ref until it is deleted — turn forwarding off for projects that should not
expose it.
