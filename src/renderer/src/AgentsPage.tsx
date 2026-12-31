import type { CardView, Orchestration } from '../../shared/types'
import type { BoardState } from './boardState'
import { Card } from './Card'
import { findTask, isOnlyDelegated } from './texts'
import type { BoardActions } from './useBoard'

interface AgentsPageProps {
  // The cards an agent is working on, or waits for an answer on.
  active: CardView[]
  state: BoardState
  actions: BoardActions
}

export function isActive({ id, session, decisions }: CardView, orchestrations: Orchestration[]): boolean {
  return session?.state === 'running' || decisions.length > 0 || orchestrations.some((x) => x.cardId === id)
}

export function AgentsPage({ active, state, actions }: AgentsPageProps) {
  // Finished sessions of the board are found on their cards. The others only have this page.
  const previous = Object.values(state.cards)
    .filter((x) => x.listId === null && x.session && !isActive(x, state.orchestrations))
    .sort((a, b) => b.id - a.id)

  // Shown with their orchestrator.
  const grouped = new Set(state.orchestrations.flatMap((x) => [x.cardId, ...x.tasks.map((task) => task.cardId)]))
  const single = active.filter((x) => !grouped.has(x.id))

  function getListId({ listId, orchestrates }: CardView) {
    return listId ?? orchestrates
  }

  // A task shows the agent it was given to, also before that one starts.
  function getAgent({ id, session }: CardView): { name: string; color?: string } {
    const task = findTask(state.orchestrations, id)
    if (task && isOnlyDelegated(state.orchestrations, task)) {
      return { name: 'Başka projeye devredildi' }
    }

    const agent = state.agents.find((x) => x.id === (task ? task.agentId : session?.agentId))
    return agent ?? { name: task || !session ? 'Ajan seçilmedi' : session.agentName }
  }

  function renderCards(cards: CardView[]) {
    return (
      <div className="agentCards">
        {cards.map((card) => (
          <section key={card.id} className="agent" aria-label={getAgent(card).name}>
            <h3>
              <span className="dot" style={{ background: getAgent(card).color ?? 'var(--line)' }} />
              {getAgent(card).name}
            </h3>
            <Card
              card={card}
              listFolder={state.lists.find((x) => x.id === getListId(card))?.context.folder ?? null}
              currentStep={state.currentSteps[card.id] ?? ''}
              orchestrations={state.orchestrations}
              lists={state.lists}
              cards={state.cards}
              isSelected={card.id === state.selection?.cardId}
              onSelect={() => void actions.select(card.id)}
            />
          </section>
        ))}
      </div>
    )
  }

  return (
    <main className="agents">
      {state.orchestrations.map(({ listId, cardId, tasks }) => (
        <section key={cardId} className="orchestration" aria-label={state.lists.find((x) => x.id === listId)?.name}>
          {state.cards[cardId] && renderCards([state.cards[cardId]])}
          <div className="tasks">{renderCards(tasks.map((x) => state.cards[x.cardId]).filter(Boolean))}</div>
        </section>
      ))}
      {single.length > 0 && renderCards(single)}
      {single.length === 0 && state.orchestrations.length === 0 && (
          <p className="emptyPage">
            Şu an çalışan ajan yok. Soldan yeni bir session aç ya da Yapılacaklar sayfasında bir kartı sürükleyip orchestrator'e ya da bir modele bırak.
          </p>
        )}
      {previous.length > 0 && (
        <>
          <h3 className="sectionTitle">Önceki session'lar</h3>
          {renderCards(previous)}
        </>
      )}
    </main>
  )
}
