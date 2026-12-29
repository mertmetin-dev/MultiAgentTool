import type { AgentInfo, SessionInput } from '../../shared/types'
import { CodeSettings } from './CodeSettings'

export const emptySession: SessionInput = { agentId: '', prompt: '', folder: null }

interface NewSessionPageProps {
  input: SessionInput
  agents: AgentInfo[]
  projects: string[]
  isStarting: boolean
  onChange(change: Partial<SessionInput>): void
  onPickFolder(): Promise<string | null>
  onStart(): void
}

export function NewSessionPage({ input, agents, projects, isStarting, onChange, onPickFolder, onStart }: NewSessionPageProps) {
  const canStart = !isStarting && input.prompt.trim() !== '' && input.agentId !== ''

  return (
    <main className="newSession">
      <textarea
        autoFocus
        value={input.prompt}
        placeholder="Ajan ne yapsın?"
        aria-label="Görev"
        onChange={(x) => onChange({ prompt: x.target.value })}
        onKeyDown={(x) => {
          if (x.key === 'Enter' && !x.shiftKey && !x.nativeEvent.isComposing) {
            x.preventDefault()
            if (canStart) onStart()
          }
        }}
      />

      <div className="agentChoice" role="radiogroup" aria-label="Model">
        {agents.map((agent) => (
          <label key={agent.id}>
            <input
              type="radio"
              name="agent"
              checked={input.agentId === agent.id}
              onChange={() => onChange({ agentId: agent.id })}
            />
            <span className="dot" style={{ background: agent.color }} />
            <strong>{agent.name}</strong>
            <span className="muted">{agent.provider}</span>
          </label>
        ))}
      </div>

      <CodeSettings folder={input.folder} projects={projects} listFolder={null} onChange={onChange} onPickFolder={onPickFolder} />
      {input.folder === null && (
        <p className="muted">Klasör seçmezsen ajan boş bir klasörde çalışır. Notlarını ve projelerini okuyabilir, değiştiremez.</p>
      )}

      <button className="primary" disabled={!canStart} onClick={onStart}>
        Başlat
      </button>
    </main>
  )
}
