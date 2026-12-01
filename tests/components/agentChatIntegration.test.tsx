import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentChatDock } from '../../src/renderer/components/AgentChatDock'
import type { Platform } from '../../src/renderer/platform'
import { renderApp } from './render'

afterEach(cleanup)

// AgentChatDock is the exact component App.tsx mounts: it owns the chat state and calls
// platform.agent.send. Only the platform's send is faked here (the main-process boundary).
describe('AgentChat wired to a fake platform.agent.send', () => {
  type Send = Platform['agent']['send']
  const fakeAgent = (send: Send): Partial<Platform> => ({
    agent: {
      start: vi.fn(),
      stop: vi.fn(),
      onStateChanged: () => () => undefined,
      getSettings: vi.fn(),
      saveSettings: vi.fn(),
      send,
      onApprovalRequest: () => () => undefined,
      approvalReply: vi.fn()
    }
  })

  it('appends the user message, then the assistant reply once the send resolves', async () => {
    const send = vi.fn<Send>().mockResolvedValue({ reply: 'the overtravel is on line 3', toolCalls: [{ name: 'get_diagnostics', summary: '' }] })
    renderApp(<AgentChatDock visionCapable onClose={() => undefined} />, fakeAgent(send))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'why does this alarm?' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    expect(screen.getByText('why does this alarm?')).toBeTruthy()
    await waitFor(() => expect(screen.getByText('the overtravel is on line 3')).toBeTruthy())
    expect(send).toHaveBeenCalledWith({ text: 'why does this alarm?' })
    expect(screen.getByText(/get_diagnostics/)).toBeTruthy()
  })

  it('shows the provider error and keeps the user message', async () => {
    const send = vi.fn<Send>().mockRejectedValue(new Error('Ollama request failed: connection refused'))
    renderApp(<AgentChatDock visionCapable onClose={() => undefined} />, fakeAgent(send))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByText(/connection refused/)).toBeTruthy())
    expect(screen.getByText('hello')).toBeTruthy()
  })
})

describe('AgentChatDock approval gate', () => {
  type RequestListener = (req: { id: string; oldText: string; newText: string }) => void

  it('shows the approval card on the first request, and auto-approves after "always approve" is clicked once', () => {
    let requestListener: RequestListener = () => undefined
    const approvalReply = vi.fn().mockResolvedValue(undefined)
    const fakePlatform: Partial<Platform> = {
      agent: {
        start: vi.fn(),
        stop: vi.fn(),
        onStateChanged: () => () => undefined,
        getSettings: vi.fn(),
        saveSettings: vi.fn(),
        send: vi.fn().mockResolvedValue({ reply: 'ok', toolCalls: [] }),
        onApprovalRequest: (l: RequestListener) => {
          requestListener = l
          return () => undefined
        },
        approvalReply
      }
    }
    renderApp(<AgentChatDock visionCapable onClose={() => undefined} />, fakePlatform)

    act(() => requestListener({ id: '1', oldText: 'a', newText: 'b' }))
    expect(screen.getByRole('button', { name: /always/i })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /always/i }))
    expect(approvalReply).toHaveBeenCalledWith('1', true)
    // the card clears once the first request is resolved
    expect(screen.queryByRole('button', { name: /always/i })).toBeNull()

    // a second request auto-approves without showing the card again
    act(() => requestListener({ id: '2', oldText: 'c', newText: 'd' }))
    expect(approvalReply).toHaveBeenCalledWith('2', true)
    expect(screen.queryByRole('button', { name: /always/i })).toBeNull()
  })

  it('resolves an abandoned approval request as rejected when the dock unmounts', () => {
    let requestListener: RequestListener = () => undefined
    const approvalReply = vi.fn().mockResolvedValue(undefined)
    const fakePlatform: Partial<Platform> = {
      agent: {
        start: vi.fn(),
        stop: vi.fn(),
        onStateChanged: () => () => undefined,
        getSettings: vi.fn(),
        saveSettings: vi.fn(),
        send: vi.fn().mockResolvedValue({ reply: 'ok', toolCalls: [] }),
        onApprovalRequest: (l: RequestListener) => {
          requestListener = l
          return () => undefined
        },
        approvalReply
      }
    }
    const { unmount } = renderApp(<AgentChatDock visionCapable onClose={() => undefined} />, fakePlatform)

    act(() => requestListener({ id: '1', oldText: 'a', newText: 'b' }))
    expect(screen.getByRole('button', { name: /always/i })).toBeTruthy()
    expect(approvalReply).not.toHaveBeenCalled()

    unmount()
    expect(approvalReply).toHaveBeenCalledWith('1', false)
  })
})
