// Main-process side of the apply_edit approval gate: asks the renderer to show a diff and
// approve or reject it, correlated back by a per-request id. Mirrors src/main/mcp/bridge.ts's
// createAgentBridge, but has NO timeout: a human may take arbitrarily long to review a diff.
// ponytail: channel name is a local literal; Task 4 wires it into preload/ipcMain.
import { randomUUID } from 'node:crypto'

export const APPROVAL_REQUEST_CHANNEL = 'agent:approvalRequest'

export interface ApprovalGate {
  request: (oldText: string, newText: string) => Promise<boolean>
}

/** The slice of BrowserWindow this needs; kept narrow so this file has no Electron import to mock. */
interface WindowLike {
  webContents: { send: (channel: string, payload: unknown) => void }
}

/**
 * `getWindow` returns the window to ask (null if there is none to answer).
 * `onReply` is called once, here, with the handler the caller must invoke (e.g. from its own
 * `ipcMain.handle`) whenever the renderer approves or rejects a request by id.
 */
export function createApprovalGate(
  getWindow: () => WindowLike | null,
  onReply: (handler: (id: string, approved: boolean) => void) => void
): ApprovalGate {
  const pending = new Map<string, (approved: boolean) => void>()

  onReply((id, approved) => {
    const resolve = pending.get(id)
    if (!resolve) return // unknown or already-answered reply: nothing to resolve
    pending.delete(id)
    resolve(approved)
  })

  return {
    request(oldText: string, newText: string): Promise<boolean> {
      const win = getWindow()
      if (!win) return Promise.reject(new Error('no active window'))
      const id = randomUUID()
      return new Promise<boolean>((resolve) => {
        pending.set(id, resolve)
        win.webContents.send(APPROVAL_REQUEST_CHANNEL, { id, oldText, newText })
      })
    }
  }
}
