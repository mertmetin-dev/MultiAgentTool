import { Folder } from 'lucide-react'
import { type DragEvent, useEffect, useState } from 'react'
import type { CardView, Orchestration, SessionView } from '../../shared/types'
import { findTask, folderName, formatDetails, getStatus } from './texts'

interface CardProps {
  card: CardView
  // Folder with the code of the list the card is in.
  projectFolder: string | null
  currentStep: string
  orchestrations: Orchestration[]
  // Titles of the cards this one can wait for.
  cards: Record<number, CardView>
  isSelected: boolean
  isDragged?: boolean
  // The card can only be dragged when this is given.
  onDragStart?(event: DragEvent): void
  onDragEnd?(): void
  onSelect(): void
}

export function Card({
  card, projectFolder, currentStep, orchestrations, cards, isSelected, isDragged, onDragStart, onDragEnd, onSelect
}: CardProps) {
  const { session } = card
  const status = getStatus(card, orchestrations)
  const isRunning = session?.state === 'running'
  const waitsFor = (findTask(orchestrations, card.id)?.waitsFor ?? []).map((x) => cards[x]?.title).filter(Boolean)

  return (
    <article
      className={`card${isSelected ? ' selected' : ''}${isDragged ? ' dragged' : ''}`}
      role="button"
      tabIndex={0}
      draggable={onDragStart !== undefined}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onSelect}
      onKeyDown={(x) => x.key === 'Enter' && onSelect()}
    >
      <p>{card.title}</p>
      {card.kind === 'code' && <p className="muted folder"><Folder size={14} />{folderName(card.folder ?? projectFolder)}</p>}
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
