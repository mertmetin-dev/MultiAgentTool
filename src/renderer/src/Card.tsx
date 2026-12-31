import { Archive, ArchiveRestore, ArrowUpRight, Circle, CircleCheck, CornerDownRight, Folder, Paperclip } from 'lucide-react'
import { type DragEvent, type ReactNode, useEffect, useState } from 'react'
import type { BoardList, CardView, Orchestration, SessionView } from '../../shared/types'
import {
  describeAttachments, describeDelegatedFrom, describeDelegatedTo, findDelegationsFrom, findTask, folderName, formatDetails,
  formatTime, getStatus
} from './texts'

interface CardProps {
  card: CardView
  // Folder of the list the card is in.
  listFolder: string | null
  currentStep: string
  orchestrations: Orchestration[]
  lists: BoardList[]
  // Titles of the cards this one can wait for.
  cards: Record<number, CardView>
  isSelected: boolean
  isDragged?: boolean
  // The card can only be dragged when this is given.
  onDragStart?(event: DragEvent): void
  onDragEnd?(): void
  onSelect(): void
  // Only cards in their list, or in its archive, can be marked and archived.
  onDone?(isDone: boolean): void
  onArchive?(isArchived: boolean): void
}

export function Card({
  card, listFolder, currentStep, orchestrations, lists, cards, isSelected, isDragged, onDragStart, onDragEnd, onSelect,
  onDone, onArchive
}: CardProps) {
  const { session } = card
  const folder = card.folder ?? listFolder
  const status = getStatus(card, orchestrations)
  const isRunning = session?.state === 'running'
  const isDone = card.doneAt !== null
  const isArchived = card.archivedAt !== null
  // An agent or an orchestrator has the card.
  const isBusy = isRunning || status?.look === 'queued'
  const task = findTask(orchestrations, card.id)
  const waitsFor = (task?.waitsFor ?? []).map((x) => cards[x]?.title).filter(Boolean)
  const ownOrchestration = orchestrations.find((x) => x.cardId === card.id)
  const delegatedFrom = task?.delegatedFrom
  const delegatedTo = ownOrchestration ? ownOrchestration.delegations : findDelegationsFrom(orchestrations, card.id)
  const listName = (listId: number) => lists.find((x) => x.id === listId)?.name ?? `#${listId}`

  return (
    <article
      className={`card${isSelected ? ' selected' : ''}${isDragged ? ' dragged' : ''}${isDone && !isArchived ? ' done' : ''}`}
      role="button"
      tabIndex={0}
      draggable={onDragStart !== undefined}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onSelect}
      onKeyDown={(x) => x.key === 'Enter' && x.target === x.currentTarget && onSelect()}
    >
      <div className="cardTitle">
        {onDone && !isArchived && !isBusy && (
          <CardButton label={isDone ? 'Yapılmadı olarak işaretle' : 'Yapıldı olarak işaretle'} onClick={() => onDone(!isDone)}>
            {isDone ? <CircleCheck size={17} /> : <Circle size={17} />}
          </CardButton>
        )}
        <p>{card.title}</p>
        {onArchive && isDone && !isBusy && (
          <CardButton label={isArchived ? 'Arşivden çıkar' : 'Arşivle'} onClick={() => onArchive(!isArchived)}>
            {isArchived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
          </CardButton>
        )}
      </div>
      {card.archivedAt && <p className="muted">{`Arşivlendi: ${formatTime(card.archivedAt)}`}</p>}
      {(folder || card.attachments.length > 0) && (
        <div className="cardMeta">
          {folder && <p className="muted folder"><Folder size={14} />{folderName(folder)}</p>}
          {card.attachments.length > 0 && (
            <span className="muted attachmentCount" title={describeAttachments(card.attachments.length)}>
              <Paperclip size={13} />{card.attachments.length}
            </span>
          )}
        </div>
      )}
      {delegatedFrom && (
        <p className="muted delegationLink">
          <CornerDownRight size={13} />
          {describeDelegatedFrom(listName(delegatedFrom.listId), cards[delegatedFrom.cardId]?.title ?? `#${delegatedFrom.cardId}`)}
        </p>
      )}
      {delegatedTo.map((x) => (
        <p key={x.cardId} className="muted delegationLink">
          <ArrowUpRight size={13} />
          {describeDelegatedTo(listName(x.listId), cards[x.cardId]?.title ?? `#${x.cardId}`, x.state)}
        </p>
      ))}
      {status && (
        <>
          {isRunning && currentStep && <p className="muted ellipsis">{currentStep}</p>}
          {waitsFor.length > 0 && <p className="muted">{`Önce bitmesi gereken: ${waitsFor.join(', ')}`}</p>}
          <div className="statusLine">
            <span className={`status ${status.look}`}>
              {status.isRunning && <span className="pulse" />}
              {status.label}
            </span>
            {status.isRunning && card.decisions.length > 0 && <span className="status waiting">Cevap bekliyor</span>}
            {session && status.look !== 'queued' && <Duration session={session} />}
          </div>
        </>
      )}
    </article>
  )
}

// The card itself reacts to a click as well.
function CardButton({ label, onClick, children }: { label: string; onClick(): void; children: ReactNode }) {
  return (
    <button
      className="plain mark"
      aria-label={label}
      title={label}
      onClick={(x) => {
        x.stopPropagation()
        onClick()
      }}
    >
      {children}
    </button>
  )
}

function Duration({ session }: { session: SessionView }) {
  const [now, setNow] = useState(Date.now)

  useEffect(() => {
    if (session.state !== 'running') {
      return
    }

    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [session.state])

  return <span className="muted">{formatDetails(session, now)}</span>
}
