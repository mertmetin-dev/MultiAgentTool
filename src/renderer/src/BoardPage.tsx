import { type DragEvent, useState } from 'react'
import type { AgentInfo } from '../../shared/types'
import { AddBox } from './AddBox'
import type { BoardState } from './boardState'
import { List } from './List'
import type { BoardActions } from './useBoard'

export interface Dragged {
  type: 'card' | 'list'
  id: number
}

interface BoardPageProps {
  state: BoardState
  actions: BoardActions
}

export function BoardPage({ state, actions }: BoardPageProps) {
  const [dragged, setDragged] = useState<Dragged | null>(null)
  const isIdleCard = dragged?.type === 'card' && state.cards[dragged.id]?.session?.state !== 'running'

  const unusedNames = state.listNames.filter((x) => !state.lists.some((list) => list.name.toLowerCase() === x.toLowerCase()))

  function onListDragOver(event: DragEvent) {
    if (dragged?.type === 'list') {
      event.preventDefault()
    }
  }

  function onListDrop(event: DragEvent) {
    if (dragged?.type === 'list') {
      event.preventDefault()
      setDragged(null)
      void actions.moveList(dragged.id, findListIndex(event))
    }
  }

  return (
    <div className="boardPage">
      <main className="board" onDragEnter={onListDragOver} onDragOver={onListDragOver} onDrop={onListDrop}>
        {state.lists.map((list) => (
          <List
            key={list.id}
            list={list}
            cards={(state.order[list.id] ?? []).map((id) => state.cards[id])}
            currentSteps={state.currentSteps}
            selectedId={state.selection?.cardId ?? null}
            dragged={dragged}
            onDrag={setDragged}
            actions={actions}
          />
        ))}
        <div className="column">
          <AddBox label="Liste ekle" placeholder="Proje adı" suggestions={unusedNames} onAdd={actions.addList} />
        </div>
      </main>

      {isIdleCard && (
        <footer className="agentBar">
          <p className="muted">Başlatmak için kartı bir modele bırak</p>
          <div>
            {state.agents.map((agent) => (
              <AgentTarget
                key={agent.id}
                agent={agent}
                onDrop={() => {
                  setDragged(null)
                  void actions.start(dragged.id, agent.id)
                }}
              />
            ))}
          </div>
        </footer>
      )}
    </div>
  )
}

function AgentTarget({ agent, onDrop }: { agent: AgentInfo; onDrop(): void }) {
  const [isDropTarget, setIsDropTarget] = useState(false)

  function accept(event: DragEvent) {
    event.preventDefault()
    setIsDropTarget(true)
  }

  return (
    <div
      className={isDropTarget ? 'agentTarget dropTarget' : 'agentTarget'}
      // Both events have to accept the card, or a drop right after entering is refused.
      onDragEnter={accept}
      onDragOver={accept}
      onDragLeave={() => setIsDropTarget(false)}
      onDrop={(x) => {
        x.preventDefault()
        onDrop()
      }}
    >
      <span className="dot" style={{ background: agent.color }} />
      <strong>{agent.name}</strong>
      <span className="muted">{agent.provider}</span>
    </div>
  )
}

// Counts the other lists whose middle is left of the pointer.
function findListIndex(event: DragEvent): number {
  return [...event.currentTarget.querySelectorAll('.list:not(.dragged)')].filter((x) => {
    const { left, width } = x.getBoundingClientRect()
    return event.clientX > left + width / 2
  }).length
}
