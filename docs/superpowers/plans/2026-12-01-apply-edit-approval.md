# apply_edit Approval Gate (Chat Path) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Before the built-in chat agent's `apply_edit` tool call actually changes the document, show the user a diff summary in `AgentChatDock` and wait for Approve / Reject / "Always approve for this session" — without touching the external MCP server's `apply_edit` path, which keeps today's immediate-apply + Undo behavior.

**Architecture:** A new, timeout-free main↔renderer correlation-id channel (mirroring the existing agent-request bridge's shape, but distinct from it) lets `src/main/agent/index.ts`'s chat-path-only `runTool` ask the renderer for a yes/no before calling the shared `applyEdit` tool function. The renderer side (`AgentChatDock`) either auto-replies "approved" (once the user has picked "always approve" for this dock's lifetime) or shows a new pending-approval card in `AgentChat.tsx` and waits for a click.

**Tech Stack:** Existing Electron IPC conventions (`CHANNELS`, `ipcMain.handle`, `webContents.send`), existing Vitest/`renderApp`/`@testing-library/react` test conventions.

**Spec:** `docs/superpowers/specs/2026-12-01-apply-edit-approval-design.md`

## Global Constraints

- No change to the external MCP server's `apply_edit` behavior — `src/main/mcp/server.ts` and `src/main/mcp/tools.ts`'s `applyEdit` keep their current signature and behavior unchanged; the MCP path never goes through the new approval channel.
- No approval gating on any read-only tool (`get_program`, `get_diagnostics`, `get_collisions`, `explain_diagnostic`, `rerun_simulation`) — only `apply_edit`, and only on the chat path.
- The approval wait has no fixed timeout and must not share or be capped by `src/main/mcp/bridge.ts`'s existing 30s tool-call timeout — a human reviewing a diff may reasonably take longer than that.
- "Always approve for this session" is in-memory only, scoped to one `AgentChatDock` mount (resets when the dock closes and reopens), never persisted to disk, and can never apply before the user has approved at least one real diff.
- A rejected edit must not call `applyEdit`/the bridge at all, and must tell the model clearly that the user rejected it so it tries a different approach rather than retrying blindly.

## Review Focus

- The approval wait must never time out on its own — a human taking minutes to review a diff must not be told "agent request timed out" by the unrelated `bridge.ts` mechanism. Owned by Task 1.
- A rejected edit must produce zero calls to `tools.applyEdit`/the agent bridge, and a clear tool-result message back to the model — never a silent no-op or an ambiguous error. Owned by Task 3.
- "Always approve" must start `false` on every fresh dock mount and must never cause the very first `apply_edit` request in a session to skip the card. Owned by Task 6.
- `apply_edit` called with input that fails `tools.applyEdit`'s own validation must still fail validation after approval (approving garbage doesn't bypass the existing zod check) — the approval step only decides whether to attempt the edit, not whether it's well-formed. Owned by Task 3.
- The external MCP path's `apply_edit` call must remain completely untouched by this feature — verified by Task 4's explicit diff check, not a runtime test (there is no code path for a request to accidentally flow there).

---

### Task 1: Approval gate IPC primitive (main-side)

**Files:**
- Create: `src/main/agent/approval.ts`
- Test: `tests/approvalGate.test.ts`

**Interfaces:**
- Produces (consumed by Task 4):
```ts
// src/main/agent/approval.ts
export interface ApprovalGate { request: (oldText: string, newText: string) => Promise<boolean> }
interface WindowLike { webContents: { send: (channel: string, payload: unknown) => void } }
export function createApprovalGate(
  getWindow: () => WindowLike | null,
  onReply: (handler: (id: string, approved: boolean) => void) => void
): ApprovalGate
```

- [ ] **Step 1: Write the failing test**

```ts
// tests/approvalGate.test.ts
import { describe, expect, it, vi } from 'vitest'
import { createApprovalGate } from '../src/main/agent/approval'

describe('createApprovalGate', () => {
  it('sends a request and resolves true/false when the matching reply arrives', async () => {
    const sent: unknown[] = []
    const win = { webContents: { send: (channel: string, payload: unknown) => sent.push({ channel, payload }) } }
    let reply: (id: string, approved: boolean) => void = () => undefined
    const gate = createApprovalGate(() => win, (handler) => { reply = handler })
    const pending = gate.request('old text', 'new text')
    expect(sent).toHaveLength(1)
    const { id } = sent[0] as { payload: { id: string } }
    reply(id, true)
    expect(await pending).toBe(true)
  })

  it('resolves false when the matching reply says false', async () => {
    const sent: unknown[] = []
    const win = { webContents: { send: (channel: string, payload: unknown) => sent.push({ channel, payload }) } }
    let reply: (id: string, approved: boolean) => void = () => undefined
    const gate = createApprovalGate(() => win, (handler) => { reply = handler })
    const pending = gate.request('a', 'b')
    const { id } = sent[0] as { payload: { id: string } }
    reply(id, false)
    expect(await pending).toBe(false)
  })

  it('never resolves on its own without a reply, however long it waits (no built-in timeout)', async () => {
    vi.useFakeTimers()
    const win = { webContents: { send: () => undefined } }
    const gate = createApprovalGate(() => win, () => undefined)
    let settled = false
    void gate.request('a', 'b').then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000) // 10 minutes — far past bridge.ts's 30s
    expect(settled).toBe(false)
    vi.useRealTimers()
  })

  it('rejects immediately with no request sent when there is no window', async () => {
    const gate = createApprovalGate(() => null, () => undefined)
    await expect(gate.request('a', 'b')).rejects.toThrow()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/approvalGate.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Implement `createApprovalGate` in `src/main/agent/approval.ts`**

Mirror `src/main/mcp/bridge.ts`'s `createAgentBridge` shape closely: a `pending` map keyed by a `crypto.randomUUID()` id, `onReply` registered once at construction, `request` sends `{id, oldText, newText}` via `getWindow()?.webContents.send(...)` (reject immediately with no id generated if there's no window) and returns a `Promise<boolean>` resolved when the matching id's reply arrives. Deliberately has no `setTimeout`/timer anywhere in this file — that absence is the point (see the no-timeout test above and the Global Constraints).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/approvalGate.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/main/agent/approval.ts tests/approvalGate.test.ts
git commit -m "feat: add timeout-free approval-gate IPC primitive for apply_edit"
```

---

### Task 2: Approval channel plumbing (preload, platform)

**Files:**
- Modify: `src/preload/api.ts`
- Modify: `src/preload/preload.ts`
- Modify: `src/renderer/platform/types.ts`
- Modify: `src/renderer/platform/electron.ts`
- Modify: `src/renderer/platform/browser.ts`
- Test: extend `tests/platform.test.ts` if it already covers `browser.ts`'s agent stubs (check first); otherwise no new test for this task (matches the existing convention that preload/platform wiring itself is untested glue, same as the rest of `electron.ts`).

**Interfaces:**
- Consumes: nothing from earlier tasks directly (parallel plumbing); Task 4 wires the real `createApprovalGate` behind this channel, Task 6 consumes the `Platform.agent` members this task adds.
- Produces (consumed by Tasks 4 and 6):
```ts
// src/preload/api.ts — new CHANNELS entries and CncApi members
agentApprovalRequest: 'agent:approval-request'   // main -> renderer push
agentApprovalReply: 'agent:approval-reply'       // renderer -> main invoke

export interface AgentApprovalRequest { id: string; oldText: string; newText: string }
// on CncApi:
onAgentApprovalRequest: (listener: (req: AgentApprovalRequest) => void) => () => void
agentApprovalReply: (id: string, approved: boolean) => Promise<void>
```
```ts
// src/renderer/platform/types.ts — new members on Platform['agent']
onApprovalRequest: (listener: (req: { id: string; oldText: string; newText: string }) => void) => () => void
approvalReply: (id: string, approved: boolean) => Promise<void>
```

- [ ] **Step 1: Add `agentApprovalRequest`/`agentApprovalReply` to `CHANNELS` and `CncApi` in `src/preload/api.ts`**

Follow the file's exact existing conventions for a main→renderer push (same shape as `agentRequest`/`onAgentRequest` from Task 3 of the Phase 1 plan) and a renderer→main invoke (same shape as `agentReply`). Purely additive — do not reorder or touch any existing entry.

- [ ] **Step 2: Wire the `ipcRenderer` calls in `src/preload/preload.ts`**

Mirror whatever pattern the existing `onAgentRequest`/`agentReply` entries use in this file.

- [ ] **Step 3: Extend `Platform['agent']` in `src/renderer/platform/types.ts`, `electron.ts`, and `browser.ts`**

Add `onApprovalRequest`/`approvalReply` to the `agent` member's type. In `electron.ts`, forward to `api.onAgentApprovalRequest`/`api.agentApprovalReply`. In `browser.ts`, `onApprovalRequest` is a no-op listener (returns an unsubscribe function that does nothing, since the agent server/chat feature doesn't exist in browser mode and this listener is never actually invoked there) and `approvalReply` rejects, consistent with the existing browser-mode `agent.start`/`agent.send` stubs' rejection pattern.

- [ ] **Step 4: Run the full test suite, typecheck, lint**

Run: `npx vitest run && npm run typecheck && npm run lint`
Expected: all clean, no regressions (no new tests added this task; confirm existing `tests/platform.test.ts` — if it exercises `browser.ts`'s agent stubs — still passes with the two new stub members in place).

- [ ] **Step 5: Commit**

```bash
git add src/preload/api.ts src/preload/preload.ts src/renderer/platform/types.ts src/renderer/platform/electron.ts src/renderer/platform/browser.ts
git commit -m "feat: add approval-request/reply channel plumbing to preload and Platform"
```

---

### Task 3: `apply_edit` interception in the chat-path tool dispatcher

**Files:**
- Modify: `src/main/agent/index.ts`
- Test: extend `tests/agentChat.test.ts`

**Interfaces:**
- Consumes: `ApprovalGate['request']` (Task 1) as a new injected dependency; `getProgram`/`applyEdit` from `src/main/mcp/tools.ts` (already imported in `index.ts`).
- Produces (consumed by Task 4):
```ts
// src/main/agent/index.ts — AgentChatDeps gains:
export interface AgentChatDeps {
  call: AgentBridge['call']
  loadSettings: () => Promise<AgentSettings>
  safeStorage: SafeStorageLike
  requestApproval: (oldText: string, newText: string) => Promise<boolean>
  fetchImpl?: typeof fetch
}
```

- [ ] **Step 1: Write the failing tests**

```ts
// additions to tests/agentChat.test.ts
describe('apply_edit approval gate', () => {
  const baseDeps = () => ({
    call: vi.fn(),
    loadSettings: vi.fn().mockResolvedValue({ provider: 'local', cloud: { apiKeyEncrypted: null }, local: { baseUrl: 'http://x', model: 'llama3' } }),
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() }
  })

  it('asks for approval before applying, and applies when approved', async () => {
    const requestApproval = vi.fn().mockResolvedValue(true)
    const call = vi.fn()
      .mockResolvedValueOnce({ text: 'OLD', machineId: 'm', controlId: 'c' }) // get_program (old text for the diff)
      .mockResolvedValueOnce(undefined) // apply_edit
    const chat = createAgentChat({ ...baseDeps(), call, requestApproval, fetchImpl: vi.fn() })
    // Drive runTool indirectly isn't exposed; call it through a minimal fake send that requests one apply_edit tool call then stops.
    // (Implementer: wire a fake `sendLocalMessage`-shaped response via fetchImpl mock returning a tool_use for apply_edit, then end_turn.)
    expect(requestApproval).toHaveBeenCalledWith('OLD', 'NEW')
    expect(call).toHaveBeenCalledWith('apply_edit', { text: 'NEW' })
  })

  it('never calls apply_edit when rejected, and tells the model clearly', async () => {
    const requestApproval = vi.fn().mockResolvedValue(false)
    const call = vi.fn().mockResolvedValueOnce({ text: 'OLD', machineId: 'm', controlId: 'c' })
    const chat = createAgentChat({ ...baseDeps(), call, requestApproval, fetchImpl: vi.fn() })
    // same drive-through-a-fake-provider-response setup as above
    expect(call).not.toHaveBeenCalledWith('apply_edit', expect.anything())
    // the tool result fed back to the model (visible via the mocked send's second call args) contains
    // a clear rejection message, e.g. matching /rejected/i
  })
})
```

Before writing these for real, read the existing tests in `tests/agentChat.test.ts` for the established pattern of mocking `fetchImpl` to return a `tool_use` response then an `end_turn` response (the file already does this for other tools) and follow that exact pattern rather than inventing a new harness.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/agentChat.test.ts`
Expected: FAIL — `requestApproval` not in `AgentChatDeps`, not called.

- [ ] **Step 3: Implement the interception in `runTool` in `src/main/agent/index.ts`**

Add `requestApproval` to the destructured `AgentChatDeps`. In `runTool`, before the existing `handler(toolDeps, input)` call, special-case `name === 'apply_edit'`: read `const { text: newText } = input as { text: string }`, call `const current = await getProgram(toolDeps)` to get the old text, call `const approved = await requestApproval(current.text, newText)`, and if not approved, `return { error: 'The user rejected this edit. Propose a different approach.' }` without calling the handler. If approved (or the tool is anything else), fall through to the existing `handler(toolDeps, input)` call unchanged. `tools.applyEdit`'s own zod validation still runs exactly as before once the handler is reached — the approval check only gates whether the attempt happens, not whether the input is well-formed.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/agentChat.test.ts`
Expected: PASS

- [ ] **Step 5: Run the full test suite**

Run: `npx vitest run`
Expected: PASS, no regressions.

- [ ] **Step 6: Commit**

```bash
git add src/main/agent/index.ts tests/agentChat.test.ts
git commit -m "feat: gate apply_edit on chat-path approval before applying"
```

---

### Task 4: Wire the approval gate into `main.ts`

**Files:**
- Modify: `src/main/main.ts`

**Interfaces:**
- Consumes: `createApprovalGate` (Task 1), `AgentChatDeps.requestApproval` (Task 3), `CHANNELS.agentApprovalReply` (Task 2).
- No new interfaces produced — this is the final composition point for this feature.

- [ ] **Step 1: Construct the approval gate and register its reply handler**

Next to the existing `agentBridge`/`agentChat` construction in `main.ts`, add: `const approvalGate = createApprovalGate(() => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null, (handler) => ipcMain.handle(CHANNELS.agentApprovalReply, (_e, id: unknown, approved: unknown) => { if (typeof id === 'string' && typeof approved === 'boolean') handler(id, approved) }))`. Use the same focused-window fallback pattern already used for `agentBridge` and `setAgentConnected`.

- [ ] **Step 2: Pass `requestApproval` into the existing `createAgentChat({...})` call**

Add `requestApproval: approvalGate.request` to the object already passed to `createAgentChat`.

- [ ] **Step 3: Confirm `src/main/mcp/server.ts` and `src/main/mcp/tools.ts` are untouched by this task**

Diff them against the pre-task state (e.g. `git diff src/main/mcp/server.ts src/main/mcp/tools.ts`) and confirm it's empty — this is the Review Focus item verifying the MCP path stays completely unaffected.

- [ ] **Step 4: Run the full test suite, typecheck, lint**

Run: `npx vitest run && npm run typecheck && npm run lint`
Expected: all clean.

- [ ] **Step 5: Commit**

```bash
git add src/main/main.ts
git commit -m "feat: wire the apply_edit approval gate into main.ts"
```

---

### Task 5: Pending-approval UI in `AgentChat.tsx`

**Files:**
- Modify: `src/renderer/components/AgentChat.tsx`
- Test: extend `tests/components/agentChat.test.tsx`

**Interfaces:**
- Produces (consumed by Task 6):
```ts
// src/renderer/components/AgentChat.tsx — AgentChatProps gains:
export interface AgentChatProps {
  // ...existing fields unchanged...
  pendingApproval?: { oldText: string; newText: string }
  onApprove: () => void
  onReject: () => void
  onAlwaysApprove: () => void
}
```

- [ ] **Step 1: Write the failing test**

```tsx
// additions to tests/components/agentChat.test.tsx
describe('AgentChat pending approval', () => {
  const baseProps = { messages: [], busy: false, error: null, visionCapable: true, onSend: () => undefined, onApprove: vi.fn(), onReject: vi.fn(), onAlwaysApprove: vi.fn() }

  it('shows a diff summary and three actions when a request is pending, and disables the normal input', () => {
    renderApp(<AgentChat {...baseProps} pendingApproval={{ oldText: 'G0 X0\nG1 X10', newText: 'G0 X0\nG1 X20' }} />)
    expect(screen.getByText(/2 lines/i)).toBeTruthy() // the old/new line-count summary
    expect(screen.getByRole('button', { name: /approve/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /reject/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /always/i })).toBeTruthy()
    expect(screen.getByRole('textbox')).toHaveProperty('disabled', true)
  })

  it('calls the matching callback for each action', () => {
    const onApprove = vi.fn()
    renderApp(<AgentChat {...baseProps} onApprove={onApprove} pendingApproval={{ oldText: 'a', newText: 'b' }} />)
    fireEvent.click(screen.getByRole('button', { name: /approve/i }))
    expect(onApprove).toHaveBeenCalledOnce()
  })

  it('renders no pending-approval UI when pendingApproval is undefined', () => {
    renderApp(<AgentChat {...baseProps} />)
    expect(screen.queryByRole('button', { name: /approve/i })).toBeNull()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/components/agentChat.test.tsx`
Expected: FAIL — new props/UI don't exist.

- [ ] **Step 3: Implement the pending-approval card in `AgentChat.tsx`**

When `pendingApproval` is set, render a card above (or in place of) the normal `.agent-input` row showing a line-count summary (`${oldText.split('\n').length} lines -> ${newText.split('\n').length} lines`, exact wording left to you as long as it contains both counts) with three buttons calling `onApprove`/`onReject`/`onAlwaysApprove`. Disable the normal text input and Send/Attach buttons while `pendingApproval` is set (same `disabled` mechanism the `busy` flag already uses).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/components/agentChat.test.tsx`
Expected: PASS

- [ ] **Step 5: Run the full test suite**

Run: `npx vitest run`
Expected: PASS, no regressions.

- [ ] **Step 6: Commit**

```bash
git add src/renderer/components/AgentChat.tsx tests/components/agentChat.test.tsx
git commit -m "feat: add pending-approval card to AgentChat"
```

---

### Task 6: `AgentChatDock` wiring — listen, auto-approve, or show the card

**Files:**
- Modify: `src/renderer/components/AgentChatDock.tsx`
- Modify: `src/renderer/App.tsx` (only if `AgentChatDock`'s props change in a way `App.tsx`'s mount call must reflect — check first; likely no change needed since `visionCapable`/`onClose` are unchanged)
- Test: extend `tests/agentChat.test.ts` (the integration-style one, mirroring `tests/components/agentChatIntegration.test.tsx`'s pattern) or create `tests/components/agentChatDock.test.tsx` if that's a cleaner fit — check which existing file already covers `AgentChatDock` and extend it.

**Interfaces:**
- Consumes: `Platform.agent.onApprovalRequest`/`approvalReply` (Task 2), `AgentChat`'s `pendingApproval`/`onApprove`/`onReject`/`onAlwaysApprove` props (Task 5).
- No new interfaces produced — this is the feature's final renderer-side wiring.

- [ ] **Step 1: Write the failing test**

```tsx
// extend AgentChatDock's existing test file
describe('AgentChatDock approval gate', () => {
  it('shows the approval card on the first request, and auto-approves after "always approve" is clicked once', async () => {
    let requestListener: (req: { id: string; oldText: string; newText: string }) => void = () => undefined
    const approvalReply = vi.fn().mockResolvedValue(undefined)
    const fakePlatform = {
      agent: {
        onApprovalRequest: (l: typeof requestListener) => { requestListener = l; return () => undefined },
        approvalReply,
        send: vi.fn().mockResolvedValue({ reply: 'ok', toolCalls: [] })
        // ...other agent members from existing fakes for this component's tests
      }
    }
    // render AgentChatDock with fakePlatform injected per however this test file already does it
    requestListener({ id: '1', oldText: 'a', newText: 'b' })
    // the approval card should now be visible; click "always approve"
    fireEvent.click(screen.getByRole('button', { name: /always/i }))
    expect(approvalReply).toHaveBeenCalledWith('1', true)
    // a second request auto-approves without showing the card again
    requestListener({ id: '2', oldText: 'c', newText: 'd' })
    expect(approvalReply).toHaveBeenCalledWith('2', true)
  })
})
```

Read `AgentChatDock.tsx`'s existing test file first to match its exact fake-`platform`-injection pattern (likely via `PlatformProvider` with a fake `electron`-shaped platform object, same as `tests/components/agentChatIntegration.test.tsx`) rather than inventing a new one.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run` (the extended test file)
Expected: FAIL — `AgentChatDock` doesn't yet listen for approval requests.

- [ ] **Step 3: Implement the wiring in `AgentChatDock.tsx`**

Add `const [alwaysApprove, setAlwaysApprove] = useState(false)` and `const [pendingApproval, setPendingApproval] = useState<{id: string; oldText: string; newText: string} | undefined>(undefined)`. In a `useEffect`, subscribe via `platform.agent.onApprovalRequest`: on each request, if `alwaysApprove` is true, immediately call `platform.agent.approvalReply(req.id, true)` without touching `pendingApproval` state; otherwise `setPendingApproval(req)`. Pass `pendingApproval` (just `{oldText, newText}`, dropping `id`) down to `AgentChat`, with `onApprove`/`onReject`/`onAlwaysApprove` each calling `platform.agent.approvalReply(pendingApproval.id, approve-or-not)`, clearing `pendingApproval` afterward, and `onAlwaysApprove` additionally setting `alwaysApprove` to `true` before replying `true`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run`
Expected: PASS

- [ ] **Step 5: Run the full test suite, typecheck, lint**

Run: `npx vitest run && npm run typecheck && npm run lint`
Expected: all clean, no regressions.

- [ ] **Step 6: Manual verification**

Run the app (`npm run dev` or the built-app driver), load a program, open the AI chat, ask for an edit against a real or stubbed provider, confirm the approval card appears before anything changes, confirm Approve applies it, Reject leaves the document untouched and the agent responds differently, and "Always approve" skips the card on a second edit within the same dock session but not after closing and reopening the dock.

- [ ] **Step 7: Commit**

```bash
git add src/renderer/components/AgentChatDock.tsx tests/components/agentChatIntegration.test.tsx
git commit -m "feat: wire AgentChatDock to show/auto-approve the apply_edit approval card"
```
