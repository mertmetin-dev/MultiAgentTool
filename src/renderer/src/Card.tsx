import { Folder } from 'lucide-react'
import { type DragEvent, useEffect, useState } from 'react'
import type { CardView, SessionView } from '../../shared/types'
import { describeStatus, folderName, formatDetails } from './texts'

interface CardProps {
  card: CardView
  // Folder with the code of the list the card is in.
  projectFolder: string | null
  currentStep: string
  isSelected: boolean
  isDragged?: boolean
  // The card can only be dragged when this is given.
  onDragStart?(event: DragEvent): void
  onDragEnd?(): void
  onSelect(): void
}

export function Card({ card, projectFolder, currentStep, isSelected, isDragged, onDragStart, onDragEnd, onSelect }: CardProps) {
  const { session } = card
  const isRunning = session?.state === 'running'
  const isWaiting = card.decisions.length > 0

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
      {session && (
        <>
          {isRunning && currentStep && <p className="muted ellipsis">{currentStep}</p>}
          <div className="statusLine">
            {(isRunning || !isWaiting) && (
              <span className={`status ${session.state}`}>
                {isRunning && <span className="pulse" />}
                {describeStatus(session)}
              </span>
            )}
            {isWaiting && <span className="status waiting">Cevap bekliyor</span>}
            <Duration session={session} />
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
