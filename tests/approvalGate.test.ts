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
    const { payload: { id } } = sent[0] as { payload: { id: string } }
    reply(id, true)
    expect(await pending).toBe(true)
  })

  it('resolves false when the matching reply says false', async () => {
    const sent: unknown[] = []
    const win = { webContents: { send: (channel: string, payload: unknown) => sent.push({ channel, payload }) } }
    let reply: (id: string, approved: boolean) => void = () => undefined
    const gate = createApprovalGate(() => win, (handler) => { reply = handler })
    const pending = gate.request('a', 'b')
    const { payload: { id } } = sent[0] as { payload: { id: string } }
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
