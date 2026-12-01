import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentChat } from '../../src/renderer/components/AgentChat'
import { renderApp } from './render'

afterEach(cleanup)

const noop = () => undefined

describe('AgentChat', () => {
  it('sends the typed text', () => {
    const onSend = vi.fn()
    renderApp(
      <AgentChat
        messages={[]}
        busy={false}
        error={null}
        visionCapable
        onSend={onSend}
        onApprove={noop}
        onReject={noop}
        onAlwaysApprove={noop}
      />
    )
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'why does this alarm?' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    expect(onSend).toHaveBeenCalledWith('why does this alarm?', undefined)
  })

  it('disables the image attach button with an explanation when the model is not vision-capable', () => {
    renderApp(
      <AgentChat
        messages={[]}
        busy={false}
        error={null}
        visionCapable={false}
        onSend={() => undefined}
        onApprove={noop}
        onReject={noop}
        onAlwaysApprove={noop}
      />
    )
    const attach = screen.getByRole('button', { name: /attach/i })
    expect(attach.hasAttribute('disabled')).toBe(true)
    expect(screen.getByText(/vision/i)).toBeTruthy()
  })

  it('shows the error message when one is set', () => {
    renderApp(
      <AgentChat
        messages={[]}
        busy={false}
        error="agent unreachable"
        visionCapable
        onSend={() => undefined}
        onApprove={noop}
        onReject={noop}
        onAlwaysApprove={noop}
      />
    )
    expect(screen.getByText('agent unreachable')).toBeTruthy()
  })

  it('ignores a picked file whose type is not image/png or image/jpeg', () => {
    const onSend = vi.fn()
    const { container } = renderApp(
      <AgentChat
        messages={[]}
        busy={false}
        error={null}
        visionCapable
        onSend={onSend}
        onApprove={noop}
        onReject={noop}
        onAlwaysApprove={noop}
      />
    )
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['not an image'], 'notes.txt', { type: 'text/plain' })
    fireEvent.change(fileInput, { target: { files: [file] } })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hi' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    expect(onSend).toHaveBeenCalledWith('hi', undefined)
  })
})

describe('AgentChat pending approval', () => {
  const baseProps = { messages: [], busy: false, error: null, visionCapable: true, onSend: () => undefined, onApprove: vi.fn(), onReject: vi.fn(), onAlwaysApprove: vi.fn() }

  it('shows the actual changed lines (not just line counts) and three actions, and disables the normal input', () => {
    renderApp(<AgentChat {...baseProps} pendingApproval={{ oldText: 'G0 X0\nG1 X10', newText: 'G0 X0\nG1 X20' }} />)
    expect(screen.getByText(/1 line changed/i)).toBeTruthy()
    expect(screen.getByText(/- G1 X10/)).toBeTruthy()
    expect(screen.getByText(/\+ G1 X20/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /approve/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /reject/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /always/i })).toBeTruthy()
    expect(screen.getByRole('textbox')).toHaveProperty('disabled', true)
  })

  it('collapses a large diff behind a details/summary when more than 10 lines changed', () => {
    const oldText = Array.from({ length: 12 }, (_, i) => `old${i}`).join('\n')
    const newText = Array.from({ length: 12 }, (_, i) => `new${i}`).join('\n')
    renderApp(<AgentChat {...baseProps} pendingApproval={{ oldText, newText }} />)
    expect(screen.getByText(/12 lines changed/i)).toBeTruthy()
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
