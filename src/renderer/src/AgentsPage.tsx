import type { CardView } from '../../shared/types'
import type { BoardState } from './boardState'
import { Card } from './Card'
import type { BoardActions } from './useBoard'

interface AgentsPageProps {
  // The cards an agent is working on, or waits for an answer on.
  active: CardView[]
  state: BoardState
  actions: BoardActions
}

export function isActive({ session, decisions }: CardView): boolean {
  return session?.state === 'running' || decisions.length > 0
}

export function AgentsPage({ active, state, actions }: AgentsPageProps) {
  // Finished sessions of the board are found on their cards. The others only have this page.
  const previous = Object.values(state.cards)
    .filter((x) => x.listId === null && x.session && !isActive(x))
    .sort((a, b) => b.id - a.id)

  function renderCards(cards: CardView[]) {
    return (
      <div className="agentCards">
        {cards.map((card) => (
          <section key={card.id} className="agent" aria-label={card.session?.agentName}>
            <h3>
              <span className="dot" style={{ background: state.agents.find((x) => x.id === card.session?.agentId)?.color }} />
              {card.session?.agentName}
            </h3>
            <Card
              card={card}
              projectFolder={state.lists.find((x) => x.id === card.listId)?.context.projectFolder ?? null}
              currentStep={state.currentSteps[card.id] ?? ''}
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
      {active.length > 0
        ? renderCards(active)
        : (
          <p className="emptyPage">
            Şu an çalışan ajan yok. Soldan yeni bir session aç ya da Yapılacaklar sayfasında bir kartı sürükleyip bir modele bırak.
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
