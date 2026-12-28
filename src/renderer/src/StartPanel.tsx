import { useState } from 'react'
import type { AgentInfo, CardView } from '../../shared/types'

interface StartPanelProps {
  card: CardView
  agent: AgentInfo
  note: string
  onNoteChange(text: string): void
  onSend(): Promise<void>
  onCancel(): void
}

// Asks for more information after a card was dropped on an agent. The agent starts only when the user sends it.
export function StartPanel({ card, agent, note, onNoteChange, onSend, onCancel }: StartPanelProps) {
  const [isStarting, setIsStarting] = useState(false)

  async function send() {
    setIsStarting(true)
    await onSend()
    setIsStarting(false)
  }

  return (
    <footer className="startPanel" aria-label="Ajana gönder">
      <div className="startAgent">
        <span className="dot" style={{ background: agent.color }} />
        <strong>{agent.name}</strong>
        <span className="muted">{agent.provider}</span>
      </div>
      <div>
        <p className="ellipsis">{card.title}</p>
        {card.description && <p className="muted ellipsis">{card.description}</p>}
      </div>
      <textarea
        autoFocus
        value={note}
        readOnly={isStarting}
        placeholder="Bu notla ilgili ajana ek bilgi (isteğe bağlı)"
        aria-label="Ek bilgi"
        onChange={(x) => onNoteChange(x.target.value)}
      />
      <div className="buttons">
        <button className="plain" disabled={isStarting} onClick={onCancel}>Vazgeç</button>
        <button className="primary" disabled={isStarting} onClick={() => void send()}>Gönder</button>
      </div>
    </footer>
  )
}
