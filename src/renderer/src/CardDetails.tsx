import { ArrowUp, X } from 'lucide-react'
import { useState } from 'react'
import type { CardView } from '../../shared/types'
import type { Selection } from './boardState'
import { CodeSettings } from './CodeSettings'
import { Steps } from './Steps'
import { formatStart, formatTokens } from './texts'
import type { BoardActions } from './useBoard'

interface CardDetailsProps {
  card: CardView
  selection: Selection
  projects: string[]
  // Folder with the code of the list the card is in.
  projectFolder: string | null
  reply: string
  onReplyChange(text: string): void
  actions: BoardActions
}

export function CardDetails({ card, selection, projects, projectFolder, reply, onReplyChange, actions }: CardDetailsProps) {
  const { edits, history } = selection
  const { session } = card
  const isRunning = session?.state === 'running'

  async function send() {
    if (reply.trim() && (await actions.reply(card.id, reply))) {
      onReplyChange('')
    }
  }

  return (
    <aside className="details" aria-label="Kart ayrıntıları">
      <div className="detailsHeader">
        <textarea
          className="title"
          value={edits.title}
          readOnly={isRunning}
          rows={1}
          aria-label="Başlık"
          onChange={(x) => actions.edit({ title: x.target.value })}
          onKeyDown={(x) => x.key === 'Enter' && x.preventDefault()}
        />
        <button className="plain round" onClick={() => void actions.closeCard()} aria-label="Kartı kapat"><X size={16} /></button>
      </div>

      <div className="detailsBody">
        {card.decisions.map((x) => (
          <section key={x.id} className="decision" aria-label="Onay bekleyen karar">
            <p className="muted">{`${x.project} hafızasına yazılsın mı?`}</p>
            <p>{x.text}</p>
            <div className="buttons">
              <button className="primary" onClick={() => void actions.decide(x.id, true)}>Onayla</button>
              <button className="plain" onClick={() => void actions.decide(x.id, false)}>Reddet</button>
            </div>
          </section>
        ))}

        {/* A session without a card on the board already got its task when it was started. */}
        {card.listId !== null && (
          <>
            <textarea
              className="description"
              value={edits.description}
              readOnly={isRunning}
              placeholder="Ajana gidecek ayrıntılar"
              aria-label="Görev"
              onChange={(x) => actions.edit({ description: x.target.value })}
            />
            <CodeSettings
              kind={edits.kind}
              folder={edits.folder}
              projects={projects}
              projectFolder={projectFolder}
              isDisabled={isRunning}
              onChange={actions.edit}
              onPickFolder={actions.pickFolder}
            />
          </>
        )}

        {!isRunning && (
          <div className="buttons">
            <button className="soft" onClick={() => void actions.save()}>Kaydet</button>
            <DeleteButton onDelete={() => void actions.remove(card.id)} />
          </div>
        )}

        {session?.state === 'failed' && <p className="error">{session.error}</p>}

        {history?.map((x) => (
          <section key={x.session.id} className="session">
            <p className="muted">{`${x.session.agentName} · ${formatStart(x.session)} · ${formatTokens(x.session)}`}</p>
            <Steps steps={x.steps} />
          </section>
        ))}
      </div>

      {isRunning && (
        <div className="detailsFooter">
          <button className="soft danger" onClick={() => void actions.stop(card.id)}>Ajanı durdur</button>
        </div>
      )}
      {!isRunning && session?.canContinue && (
        <div className="detailsFooter reply">
          <textarea
            value={reply}
            placeholder="Ajana yaz, aynı oturum devam etsin"
            aria-label="Yanıt"
            rows={1}
            onChange={(x) => onReplyChange(x.target.value)}
          />
          <button className="primary round" onClick={() => void send()} aria-label="Gönder"><ArrowUp size={16} /></button>
        </div>
      )}
    </aside>
  )
}

function DeleteButton({ onDelete }: { onDelete(): void }) {
  const [isConfirming, setIsConfirming] = useState(false)
  return isConfirming
    ? <button className="plain danger" onClick={onDelete}>Kartı ve geçmişini sil</button>
    : <button className="plain" onClick={() => setIsConfirming(true)}>Sil</button>
}
