import type { AgentInfo, SessionAccess, SessionInput } from '../../shared/types'
import { CodeSettings } from './CodeSettings'
import { NEW_SESSION_ACCESS_TEXTS } from './texts'

export const emptySession: SessionInput = { agentId: '', prompt: '', folder: null, access: 'readOnly' }

const ACCESS_OPTIONS: SessionAccess[] = ['readOnly', 'agentsFiles', 'agentsFull']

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
  const access = input.access ?? 'readOnly'

  function handleFolderChange(change: Partial<Pick<SessionInput, 'folder'>>) {
    onChange(change.folder ? { ...change, access: 'readOnly' } : change)
  }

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

      <CodeSettings folder={input.folder} projects={projects} listFolder={null} onChange={handleFolderChange} onPickFolder={onPickFolder} />
      {input.folder === null && (
        <fieldset className="accessChoice">
          <legend>{NEW_SESSION_ACCESS_TEXTS.legend}</legend>
          {ACCESS_OPTIONS.map((option) => {
            const text = NEW_SESSION_ACCESS_TEXTS[option]
            return (
              <label key={option}>
                <input
                  type="radio"
                  name="sessionAccess"
                  checked={access === option}
                  onChange={() => onChange({ access: option })}
                />
                <span>
                  <strong>{text.label}</strong>
                  <span className="muted">{text.description}</span>
                  {'warning' in text && <span className="accessWarning">{text.warning}</span>}
                </span>
              </label>
            )
          })}
        </fieldset>
      )}

      <button className="primary" disabled={!canStart} onClick={onStart}>
        Başlat
      </button>
    </main>
  )
}
