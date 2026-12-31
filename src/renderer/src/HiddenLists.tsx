import { Eye } from 'lucide-react'
import type { BoardList } from '../../shared/types'
import type { BoardState } from './boardState'
import { describeWaitingCards, getStatus, HIDDEN_LIST_TEXTS } from './texts'
import type { BoardActions } from './useBoard'

// Stays above the board, so the hidden lists are seen however far the board is scrolled.
export function HiddenLists({ state, actions }: { state: BoardState; actions: BoardActions }) {
  const hidden = state.lists.filter((x) => x.isHidden)
  if (hidden.length === 0) {
    return null
  }

  // The card of the orchestrator counts for its list as well.
  function countWaiting({ id }: BoardList): number {
    return Object.values(state.cards).filter((x) => (x.listId ?? x.orchestrates) === id && x.archivedAt === null
      && getStatus(x, state.orchestrations)?.look === 'waiting').length
  }

  return (
    <div className="hiddenLists" role="group" aria-label={HIDDEN_LIST_TEXTS.title}>
      <span className="muted">{HIDDEN_LIST_TEXTS.title}</span>
      {hidden.map((list) => {
        const waiting = countWaiting(list)
        return (
          <button
            key={list.id}
            className="soft"
            onClick={() => void actions.setListHidden(list.id, false)}
            title={HIDDEN_LIST_TEXTS.show}
          >
            <Eye size={14} />
            {list.name}
            {waiting > 0 && <span className="status waiting">{describeWaitingCards(waiting)}</span>}
          </button>
        )
      })}
    </div>
  )
}
