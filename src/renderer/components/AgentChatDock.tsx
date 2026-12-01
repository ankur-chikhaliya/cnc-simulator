import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { usePlatform } from '../platform'
import { AgentChat, type AgentChatImage, type AgentChatMessage } from './AgentChat'

/** Electron wraps a handler's error as "Error invoking remote method '…': Error: <message>". */
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (\w*Error: )?/, '')

/** The AI debug chat, docked over the window's corner: chat state plus the send to the main process. */
export function AgentChatDock({ visionCapable, onClose }: { visionCapable: boolean; onClose: () => void }) {
  const { t } = useI18n()
  const platform = usePlatform()
  const [messages, setMessages] = useState<AgentChatMessage[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [alwaysApprove, setAlwaysApprove] = useState(false)
  const [pendingApproval, setPendingApproval] = useState<{ id: string; oldText: string; newText: string } | undefined>(undefined)

  // Latest-value ref: the subscription effect below re-runs whenever `alwaysApprove` flips, but the
  // unmount effect must still see the CURRENT pendingApproval at actual unmount time, not whatever
  // was captured by whichever run of that effect happens to be active. Synced in its own effect
  // (not during render, which React forbids mutating a ref in) on every `pendingApproval` change.
  const pendingApprovalRef = useRef(pendingApproval)
  useEffect(() => {
    pendingApprovalRef.current = pendingApproval
  }, [pendingApproval])

  // Re-subscribes whenever `alwaysApprove` flips so the listener always sees its latest value
  // (a listener captured once by an empty-deps effect would keep the stale flag from mount).
  useEffect(
    () =>
      platform.agent.onApprovalRequest((req) => {
        if (alwaysApprove) {
          void platform.agent.approvalReply(req.id, true)
        } else {
          setPendingApproval(req)
        }
      }),
    [platform, alwaysApprove]
  )

  // If the dock unmounts (closed, tab switched away, or the renderer reloads) while a request is
  // still pending, nothing else ever replies to it — the main-process approval promise has no
  // timeout by design, so `runChatTurn` would stay parked forever. Reject it on the way out.
  // Deliberately mount-only (deps: [platform]): it must run once at real unmount, not on every
  // re-subscribe above when `alwaysApprove` changes.
  useEffect(
    () => () => {
      const pending = pendingApprovalRef.current
      if (pending) void platform.agent.approvalReply(pending.id, false)
    },
    [platform]
  )

  function resolveApproval(approved: boolean) {
    if (!pendingApproval) return
    void platform.agent.approvalReply(pendingApproval.id, approved)
    setPendingApproval(undefined)
  }

  async function send(text: string, image?: AgentChatImage) {
    setMessages((m) => [...m, { role: 'user', text }])
    setBusy(true)
    setError(null)
    try {
      const res = await platform.agent.send(image ? { text, image: { dataBase64: image.dataUrl.slice(image.dataUrl.indexOf(',') + 1), mimeType: image.mimeType } } : { text })
      setMessages((m) => [...m, { role: 'assistant', text: res.reply, toolCalls: res.toolCalls }])
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <aside className="agent-dock">
      <button className="tab-close agent-dock-close" title={t('common.close')} aria-label={t('common.close')} onClick={onClose}>×</button>
      <AgentChat
        messages={messages}
        busy={busy}
        error={error}
        visionCapable={visionCapable}
        onSend={(text, image) => void send(text, image)}
        pendingApproval={pendingApproval && { oldText: pendingApproval.oldText, newText: pendingApproval.newText }}
        onApprove={() => resolveApproval(true)}
        onReject={() => resolveApproval(false)}
        onAlwaysApprove={() => {
          setAlwaysApprove(true)
          resolveApproval(true)
        }}
      />
    </aside>
  )
}
