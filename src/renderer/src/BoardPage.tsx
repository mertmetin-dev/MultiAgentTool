import { type Dispatch, type DragEvent, type SetStateAction, useState } from 'react'
import type { AgentInfo } from '../../shared/types'
import { AddBox } from './AddBox'
import type { BoardState } from './boardState'
import { HiddenLists } from './HiddenLists'
import { List } from './List'
import { StartPanel } from './StartPanel'
import { describeMissingFolder, findTask } from './texts'
import type { BoardActions } from './useBoard'

export interface Dragged {
  type: 'card' | 'list'
  id: number
}

// Stands for the orchestrator of the project in the place of an agent.
const ORCHESTRATOR = 'orchestrator'

// A place to drop a card on. With a reason why not, it takes no card.
type Target = AgentInfo & { unavailable?: string }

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
  onPendingChange: Dispatch<SetStateAction<PendingStart | null>>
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

  // The orchestrator comes first. It needs a project folder.
  function getTargets(cardId: number): Target[] {
    const list = state.lists.find((x) => x.id === state.cards[cardId]?.listId)
    const model = state.agents.find((x) => x.id === (list && state.settings?.orchestrator.agents[list.id]))
    const { folder, missingFolder } = list?.context ?? {}
    if (!model || !folder) {
      return state.agents
    }

    const unavailable = missingFolder ? describeMissingFolder(missingFolder) : undefined
    return [{ id: ORCHESTRATOR, name: 'Orchestrator', provider: model.name, color: model.color, unavailable }, ...state.agents]
  }

  // Dragging a card closes the open one, the same way as its close button.
  function changeDragged(next: Dragged | null) {
    setDragged(next)
    if (next?.type === 'card') {
      void actions.closeCard()
    }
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
      // The pointer only knows the lists on the board, but the place counts the hidden ones too.
      const others = state.lists.filter((x) => x.id !== dragged.id)
      const next = others.filter((x) => !x.isHidden)[findListIndex(event)]
      void actions.moveList(dragged.id, next ? others.indexOf(next) : others.length)
    }
  }

  // The panel closes at once, because the answer can take long: an orchestrator reads the quotas first. When the start is
  // refused, it comes back with its text, unless another card is waiting to be sent by then.
  async function send(start: PendingStart) {
    const { cardId, agentId } = start
    const note = notes[cardId] ?? ''
    onPendingChange(null)
    if (await (agentId === ORCHESTRATOR ? actions.orchestrate(cardId, note) : actions.start(cardId, agentId, note))) {
      onNoteChange(cardId, '')
    } else {
      onPendingChange((x) => x ?? start)
    }
  }

  return (
    <div className="boardPage">
      <HiddenLists state={state} actions={actions} />
      <main className="board" onDragEnter={onListDragOver} onDragOver={onListDragOver} onDrop={onListDrop}>
        {state.lists.filter((x) => !x.isHidden).map((list) => (
          <List
            key={list.id}
            list={list}
            lists={state.lists}
            cards={(state.order[list.id] ?? []).map((id) => state.cards[id])}
            currentSteps={state.currentSteps}
            orchestrations={state.orchestrations}
            allCards={state.cards}
            selectedId={state.selection?.cardId ?? null}
            dragged={dragged}
            onDrag={changeDragged}
            actions={actions}
          />
        ))}
        <div className="column">
          <AddBox
            label="Liste ekle"
            placeholder="Proje adı"
            suggestions={unusedNames}
            option="Proje klasörü de oluştur"
            onAdd={actions.addList}
          />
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
          onSend={() => void send(pending)}
          onCancel={() => onPendingChange(null)}
        />
      )}
    </div>
  )
}

function AgentTarget({ agent, onDrop }: { agent: Target; onDrop(): void }) {
  const [isDropTarget, setIsDropTarget] = useState(false)

  // A card that is not accepted here can not be dropped.
  function accept(event: DragEvent) {
    if (!agent.unavailable) {
      event.preventDefault()
      setIsDropTarget(true)
    }
  }

  return (
    <div
      className={`agentTarget${isDropTarget ? ' dropTarget' : ''}${agent.unavailable ? ' unavailable' : ''}`}
      aria-disabled={Boolean(agent.unavailable)}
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
      <span className="muted">{agent.unavailable ?? agent.provider}</span>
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
