import { ArrowUp, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { CardView, ConnectionProposal, Orchestration, PermissionRequest } from '../../shared/types'
import type { Selection } from './boardState'
import { CodeSettings } from './CodeSettings'
import { Steps } from './Steps'
import { describeServer, findTask, formatStart, formatTokens, getVariables } from './texts'
import type { BoardActions } from './useBoard'

const PERMISSION_QUESTIONS: Record<PermissionRequest['action'], string> = {
  command: 'Ajan bu komutu çalıştırabilsin mi?',
  read: 'Ajan burayı okuyabilsin mi?',
  write: 'Ajan burayı değiştirebilsin mi?'
}

interface CardDetailsProps {
  card: CardView
  cards: Record<number, CardView>
  selection: Selection
  orchestrations: Orchestration[]
  projects: string[]
  // Folder of the list the card is in.
  listFolder: string | null
  reply: string
  onReplyChange(text: string): void
  actions: BoardActions
}

export function CardDetails({ card, cards, selection, orchestrations, projects, listFolder, reply, onReplyChange, actions }: CardDetailsProps) {
  const { edits, history } = selection
  const { session } = card
  const isRunning = session?.state === 'running'
  const ownOrchestration = orchestrations.find((x) => x.cardId === card.id)
  const task = findTask(orchestrations, card.id)?.state
  const isQueued = task === 'new' || task === 'waiting'
  // Nothing can be changed while an agent or an orchestrator has the card.
  const isLocked = isRunning || isQueued || ownOrchestration !== undefined
  const isArchived = card.archivedAt !== null
  const isReadOnly = isLocked || isArchived
  const detailsRef = useRef<HTMLElement>(null)
  const { closeCard } = actions

  // Closes the panel on a press outside it. A text selection or drag that starts inside does not count.
  useEffect(() => {
    function closeOnOutsidePress(event: PointerEvent) {
      const target = event.target
      if (!(target instanceof Element) || detailsRef.current?.contains(target)) {
        return
      }

      // A card selects itself on click, so the press is left to it. Its marks only change the card.
      if (target.closest('.card') !== null && target.closest('.mark') === null) {
        return
      }

      void closeCard()
    }

    document.addEventListener('pointerdown', closeOnOutsidePress)
    return () => document.removeEventListener('pointerdown', closeOnOutsidePress)
  }, [closeCard])

  async function send() {
    if (reply.trim() && (await actions.reply(card.id, reply))) {
      onReplyChange('')
    }
  }

  return (
    <aside ref={detailsRef} className="details" aria-label="Kart ayrıntıları">
      <div className="detailsHeader">
        <textarea
          className="title"
          value={edits.title}
          readOnly={isReadOnly}
          rows={1}
          aria-label="Başlık"
          onChange={(x) => actions.edit({ title: x.target.value })}
          onKeyDown={(x) => x.key === 'Enter' && x.preventDefault()}
        />
        <button className="plain round" onClick={() => void actions.closeCard()} aria-label="Kartı kapat"><X size={16} /></button>
      </div>

      <div className="detailsBody">
        {card.decisions.map((x) => (
          <section
            key={x.id}
            className="decision"
            aria-label={x.permission ? 'Onay bekleyen izin' : x.connection ? 'Onay bekleyen MCP bağlantısı' : 'Onay bekleyen karar'}
          >
            <p className="muted">
              {x.permission ? PERMISSION_QUESTIONS[x.permission.action]
                : x.connection ? `${x.connection.name}, ${x.project} projesine bağlansın mı?` : `${x.project} hafızasına yazılsın mı?`}
            </p>
            {x.permission && <pre className="output">{x.permission.target}</pre>}
            {x.text && <p>{x.text}</p>}
            {x.permission && <PermissionScope permission={x.permission} />}
            {x.connection && <Connection connection={x.connection} />}
            <div className="buttons">
              <button className="primary" onClick={() => void actions.decide(x.id, true)}>{x.permission ? 'İzin ver' : 'Onayla'}</button>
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
              readOnly={isReadOnly}
              placeholder="Ajana gidecek ayrıntılar"
              aria-label="Görev"
              onChange={(x) => actions.edit({ description: x.target.value })}
            />
            <CodeSettings
              folder={edits.folder}
              projects={projects}
              listFolder={listFolder}
              isDisabled={isReadOnly}
              onChange={actions.edit}
              onPickFolder={actions.pickFolder}
            />
          </>
        )}

        {!isLocked && (
          <div className="buttons">
            {!isArchived && <button className="soft" onClick={() => void actions.save()}>Kaydet</button>}
            {!isArchived && card.listId !== null && (
              <button className="soft" onClick={() => void actions.setDone(card.id, card.doneAt === null)}>
                {card.doneAt === null ? 'Yapıldı' : 'Yapılmadı'}
              </button>
            )}
            {card.doneAt !== null && (
              <button className="soft" onClick={() => void actions.setArchived(card.id, !isArchived)}>
                {isArchived ? 'Arşivden çıkar' : 'Arşivle'}
              </button>
            )}
            <DeleteButton onDelete={() => void actions.remove(card.id)} />
          </div>
        )}

        {session?.state === 'failed' && <p className="error">{session.error}</p>}

        {history?.map((x) => (
          <section key={x.session.id} className="session">
            <p className="muted">{`${x.session.agentName} · ${formatStart(x.session)} · ${formatTokens(x.session)}`}</p>
            <Steps steps={x.steps} getTitle={card.orchestrates === null ? undefined : (id) => cards[id]?.title} />
          </section>
        ))}
      </div>

      {isLocked && (
        <div className="detailsFooter">
          <button className="soft danger" onClick={() => void actions.stop(card.id)}>
            {ownOrchestration ? "Orchestrator'ü ve alt ajanlarını durdur" : isQueued ? "Kartı orchestrator'den geri al" : 'Ajanı durdur'}
          </button>
        </div>
      )}
      {!isRunning && !isQueued && !isArchived && !ownOrchestration?.isBusy && session?.canContinue && (
        <div className="detailsFooter reply">
          <textarea
            value={reply}
            placeholder={card.orchestrates === null ? 'Ajana yaz, aynı oturum devam etsin' : "Orchestrator'e yaz, aynı oturum devam etsin"}
            aria-label="Yanıt"
            rows={1}
            onChange={(x) => onReplyChange(x.target.value)}
            onKeyDown={(x) => {
              if (x.key === 'Enter' && !x.shiftKey && !x.nativeEvent.isComposing) {
                x.preventDefault()
                void send()
              }
            }}
          />
          <button className="primary round" onClick={() => void send()} aria-label="Gönder"><ArrowUp size={16} /></button>
        </div>
      )}
    </aside>
  )
}

function PermissionScope({ permission: { action, isPrefix } }: { permission: PermissionRequest }) {
  return (
    <>
      {isPrefix && <p className="error">Bu ajanda komutun sonuna başka seçenekler eklenmiş halleri de açılır.</p>}
      <p className="muted">
        {`${action === 'command' ? '' : 'Klasörse içindekiler de açılır. '}Yalnızca bu oturumda geçerli. İzin verince ajan kaldığı yerden devam eder.`}
      </p>
    </>
  )
}

// Everything that will be saved, because approving lets agents run this command and use these tools.
function Connection({ connection: { server, affects } }: { connection: ConnectionProposal }) {
  const variables = getVariables(server)
  return (
    <>
      <p className="muted">{server.url ? 'Bağlanılacak adres' : 'Bilgisayarında çalışacak komut'}</p>
      <pre className="output">{describeServer(server)}</pre>
      <p className="muted">Ajana açılacak araçlar</p>
      <p>{server.allowedTools.join(', ')}</p>
      {variables.length > 0 && <p className="muted">{`Okunacak ortam değişkenleri: ${variables.join(', ')}`}</p>}
      {affects.length > 0 && <p className="error">{`Şu projelerin ayarı da değişir: ${affects.join(', ')}`}</p>}
    </>
  )
}

function DeleteButton({ onDelete }: { onDelete(): void }) {
  const [isConfirming, setIsConfirming] = useState(false)
  return isConfirming
    ? <button className="plain danger" onClick={onDelete}>Kartı ve geçmişini sil</button>
    : <button className="plain" onClick={() => setIsConfirming(true)}>Sil</button>
}
