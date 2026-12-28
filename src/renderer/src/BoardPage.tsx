import { type DragEvent, useState } from 'react'
import type { AgentInfo } from '../../shared/types'
import { AddBox } from './AddBox'
import type { BoardState } from './boardState'
import { List } from './List'
import { StartPanel } from './StartPanel'
import { findTask } from './texts'
import type { BoardActions } from './useBoard'

export interface Dragged {
  type: 'card' | 'list'
  id: number
}

// Stands for the orchestrator of the project in the place of an agent.
const ORCHESTRATOR = 'orchestrator'

// A card that was dropped on an agent, but is not sent yet.
export interface PendingStart {
  cardId: number
  agentId: string
}

interface BoardPageProps {
  state: BoardState
  pending: PendingStart | null
  // What the user wrote for the agent, per card.
  notes: Record<number, string>
  onPendingChange(pending: PendingStart | null): void
  onNoteChange(cardId: number, text: string): void
  actions: BoardActions
}

export function BoardPage({ state, pending, notes, onPendingChange, onNoteChange, actions }: BoardPageProps) {
  const [dragged, setDragged] = useState<Dragged | null>(null)
  const isIdleCard = dragged?.type === 'card' && isIdle(dragged.id)
  const pendingCard = pending && state.cards[pending.cardId]
  const pendingAgent = pending && getTargets(pending.cardId).find((x) => x.id === pending.agentId)

  const unusedNames = state.listNames.filter((x) => !state.lists.some((list) => list.name.toLowerCase() === x.toLowerCase()))

  function isIdle(cardId: number): boolean {
    const task = findTask(state.orchestrations, cardId)?.state
    return state.cards[cardId]?.session?.state !== 'running' && task !== 'new' && task !== 'waiting'
  }

  // The orchestrator comes first. It needs a project with code.
  function getTargets(cardId: number): AgentInfo[] {
    const list = state.lists.find((x) => x.id === state.cards[cardId]?.listId)
    const model = state.agents.find((x) => x.id === (list && state.settings?.orchestrator.agents[list.id]))
    return list?.context.projectFolder && model
      ? [{ id: ORCHESTRATOR, name: 'Orchestrator', provider: model.name, color: model.color }, ...state.agents]
      : state.agents
  }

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

  // The panel stays open with its text when the start is refused.
  async function send({ cardId, agentId }: PendingStart) {
    const note = notes[cardId] ?? ''
    if (await (agentId === ORCHESTRATOR ? actions.orchestrate(cardId, note) : actions.start(cardId, agentId, note))) {
      onNoteChange(cardId, '')
      onPendingChange(null)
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
            orchestrations={state.orchestrations}
            allCards={state.cards}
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
          <p className="muted">Kartı orchestrator'e ya da bir modele bırak, göndermeden önce ek bilgi yazabilirsin</p>
          <div>
            {getTargets(dragged.id).map((agent) => (
              <AgentTarget
                key={agent.id}
                agent={agent}
                onDrop={() => {
                  setDragged(null)
                  onPendingChange({ cardId: dragged.id, agentId: agent.id })
                }}
              />
            ))}
          </div>
        </footer>
      )}

      {!isIdleCard && pending && pendingCard && pendingAgent && (
        <StartPanel
          key={`${pending.cardId} ${pending.agentId}`}
          card={pendingCard}
          agent={pendingAgent}
          note={notes[pending.cardId] ?? ''}
          onNoteChange={(text) => onNoteChange(pending.cardId, text)}
          onSend={() => send(pending)}
          onCancel={() => onPendingChange(null)}
        />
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
