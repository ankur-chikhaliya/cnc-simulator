# apply_edit Approval Gate (Chat Path) — Design Doc

## Intent & why
Today, when the in-app AI chat agent calls `apply_edit`, the edit lands
immediately in the document and the only safety net is Ctrl+Z (by design,
per the Phase 1 doc: "no separate accept/reject UI for v1"). Inspired by
Rudra (https://github.com/archish9/Rudra)'s approval-gated tool model
(write/edit/delete/command calls stop for a diff + approve/reject/always
prompt unless `--auto`), add a lightweight approval step in front of
`apply_edit` specifically for the built-in chat panel, where a human is
actually present to look at a diff before it lands — not a blind
auto-apply-then-hope-you-notice-and-undo flow.

## Customer / use case
A user chatting with the agent in `AgentChatDock` asks it to fix something;
the agent proposes an edit. Today they only find out what changed by
re-reading the document after the fact. They want to see the diff and
explicitly approve (or reject, or always-approve for the rest of this chat
session) before it's applied.

## Goals (v1)
- Before `apply_edit` actually runs (chat path only), show the user a
  diff summary (old text vs. new text) in the `AgentChatDock` and wait for
  Approve / Reject / "Always approve for this session."
- A rejection is fed back to the model as a tool result saying the user
  rejected the edit, so the model tries a different approach rather than
  blindly retrying the same edit.
- "Always approve for this session" auto-approves subsequent `apply_edit`
  calls for the rest of this chat dock's lifetime (resets when the dock is
  closed and reopened), mirroring Rudra's session-scoped `!`/`A` grants
  without persisting anything to disk.
- The first `apply_edit` call in a session always shows a real diff —
  "always approve" can only be granted after seeing at least one.

## Non-goals (v1)
- No change to the external MCP server's `apply_edit` behavior. It keeps
  today's immediate-apply + Undo-as-safety-net, unchanged.
- No approval gating on any read-only tool (`get_program`,
  `get_diagnostics`, `get_collisions`, `explain_diagnostic`,
  `rerun_simulation`) — matches Rudra's own "reads are never gated" rule.
- No persistence of the "always approve" choice across chat sessions or
  app restarts — it is in-memory only, same as Rudra's session grants.
- No sandboxing or undo-of-undo; Ctrl+Z still exists and is unaffected.

## Anti-goals
- Never let "always approve" apply retroactively to an edit the user
  never actually saw a diff for.
- Never gate the MCP path on a UI an external client cannot see — that
  would reintroduce the exact unbounded-hang failure mode Phase 1's final
  review fixed (timeouts everywhere on the chat path).
- Never silently drop or corrupt a rejected edit's context — the model
  must be told clearly that the user rejected it, not given an ambiguous
  error.

## Constraints (from the existing codebase)
- `src/main/mcp/bridge.ts`'s existing 30s timeout governs the unrelated
  main→renderer tool-execution round trip (get_program/get_diagnostics/
  etc.) added in Phase 1's final fix wave. This new approval wait is a
  separate concern and must not share or be capped by that timeout — a
  human reviewing a diff may reasonably take longer than 30s.
- `src/main/mcp/tools.ts`'s `applyEdit` is shared by both the MCP path and
  the chat path (Task 4) and must keep its current signature/behavior
  unchanged — the MCP path calls it directly with no gate.
- `src/main/agent/chatLoop.ts`'s `runChatTurn` (Task 9) is the one place
  in the chat path that decides which tool to call next — the gate must
  slot into its tool-dispatch loop without breaking the existing
  `maxToolCalls` cap or the loop's termination guarantee.
- `src/renderer/components/AgentChat.tsx`/`AgentChatDock.tsx` (Task 10/11)
  are the only UI this feature touches on the renderer side.

## Approaches considered
1. **Gate inside `tools.applyEdit` itself.** Rejected: that function is
   shared with the MCP path; gating it there would hang an external
   client with no UI to approve anything.
2. **[Selected] Gate inside the chat path's tool-dispatch, before
   `apply_edit` reaches `runTool`, via a new main→renderer approval
   request/reply.** Keeps `tools.applyEdit` and the MCP path untouched;
   the gate lives entirely in code that's already chat-path-only
   (`src/main/agent/index.ts`'s `runTool` closure / `chatLoop.ts`).
3. **Optimistic apply + offer to revert afterward.** Rejected: doesn't
   stop the edit from landing before review, which is weaker than what
   was asked for (CIMCO/Rudra-style review-before-apply, not
   apply-then-maybe-undo).

## Decided architecture
- New IPC channel pair (naming left to the builder, e.g.
  `agentApprovalRequest` / `agentApprovalReply`), same correlation-id
  shape as the existing agent-request bridge, but with no fixed timeout —
  it waits for a real human click.
- In the chat path only (`src/main/agent/index.ts`'s `runTool` dispatch,
  consumed by `chatLoop.ts`'s loop): when the tool name is `apply_edit`,
  before calling `tools.applyEdit`, send an approval request to the
  renderer carrying the proposed new text (the diff is computed against
  whatever `get_program` currently returns) and await the reply.
  - Approved (or session auto-approve is on): proceed to call
    `tools.applyEdit` exactly as today.
  - Rejected: skip the call; return a tool result text telling the model
    the user rejected this edit and to propose a different approach.
- `AgentChatDock`/`AgentChat.tsx`: a new pending-approval card (diff
  summary, Approve / Reject / "Always approve this session" buttons)
  replacing or sitting above the normal input while a request is
  outstanding. A per-dock boolean (reset when the dock closes) tracks
  "always approve."
- The MCP path (`src/main/mcp/server.ts` → `tools.applyEdit`) is
  completely unaffected — it never goes through this new channel.

## What's left to the builder
- Exact diff-summary format shown to the user (full unified diff vs. a
  short +N/-M style summary with an expand option).
- Exact IPC channel names and payload shapes, following the existing
  `preload/api.ts` `CHANNELS` conventions.
- Where the per-dock "always approve" flag lives (component state passed
  down into the send call, vs. state tracked in main keyed by window) —
  either is fine as long as it resets when the dock closes/reopens and
  never applies before the first real approval.
- Exact wording of the tool-result text sent back to the model on
  rejection.
