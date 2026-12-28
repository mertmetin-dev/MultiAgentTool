import { Bot, Settings, SquareKanban, SquarePen, X } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { AgentsPage, isActive } from './AgentsPage'
import { BoardPage, type PendingStart } from './BoardPage'
import { CardDetails } from './CardDetails'
import { emptySession, NewSessionPage } from './NewSessionPage'
import { SettingsPage } from './SettingsPage'
import { useBoard } from './useBoard'

const HIGH_QUOTA = 80

type Page = 'new' | 'board' | 'agents' | 'settings'

const PAGE_TITLES: Record<Page, string> = { new: 'Yeni session', board: 'Yapılacaklar', agents: 'Ajanlar', settings: 'Ayarlar' }

export function App() {
  const { state, message, actions } = useBoard()
  const [page, setPage] = useState<Page>('board')
  // Replies that are not sent yet, so closing a card does not lose them.
  const [replies, setReplies] = useState<Record<number, string>>({})
  // Kept here, so looking at another page does not lose what is written.
  const [newSession, setNewSession] = useState(emptySession)
  const [pendingStart, setPendingStart] = useState<PendingStart | null>(null)
  const [startNotes, setStartNotes] = useState<Record<number, string>>({})
  const [isStarting, setIsStarting] = useState(false)
  const selected = state.selection && state.cards[state.selection.cardId]
  const active = Object.values(state.cards).filter((x) => isActive(x, state.orchestrations))

  async function startSession() {
    setIsStarting(true)
    if (await actions.startNew(newSession)) {
      setNewSession((x) => ({ ...x, prompt: '' }))
      setPage('agents')
    }

    setIsStarting(false)
  }

  function renderMenuItem(target: Page, icon: ReactNode, count = 0) {
    return (
      <button aria-current={page === target ? 'page' : undefined} onClick={() => setPage(target)}>
        {icon}
        {PAGE_TITLES[target]}
        {count > 0 && <span className="count">{count}</span>}
      </button>
    )
  }

  return (
    <div className="app">
      <nav className="menu">
        <h1>MultiAgentTool</h1>
        {renderMenuItem('new', <SquarePen size={17} />)}
        {renderMenuItem('board', <SquareKanban size={17} />)}
        {renderMenuItem('agents', <Bot size={17} />, active.length)}
        {renderMenuItem('settings', <Settings size={17} />)}
      </nav>

      <div className="content">
        <header className="header">
          <h2>{PAGE_TITLES[page]}</h2>
          <div className="quotas">
            {state.quotas.map((x) => (
              <div key={x.label} className="quota">
                <span className="muted">{x.label}</span>
                <progress className={x.percent >= HIGH_QUOTA ? 'high' : ''} value={x.percent} max={100} aria-label={x.label} />
                <strong>%{Math.round(x.percent)}</strong>
              </div>
            ))}
          </div>
        </header>

        {message && (
          <div className="message" role="alert">
            <span>{message}</span>
            <button className="plain round" onClick={actions.clearMessage} aria-label="Mesajı kapat"><X size={15} /></button>
          </div>
        )}

        <div className="workspace">
          {page === 'new' && (
            <NewSessionPage
              input={newSession}
              agents={state.agents}
              projects={state.projects}
              isStarting={isStarting}
              onChange={(change) => setNewSession((x) => ({ ...x, ...change }))}
              onPickFolder={actions.pickFolder}
              onStart={() => void startSession()}
            />
          )}
          {page === 'board' && (
            <BoardPage
              state={state}
              pending={pendingStart}
              notes={startNotes}
              onPendingChange={setPendingStart}
              onNoteChange={(cardId, text) => setStartNotes((x) => ({ ...x, [cardId]: text }))}
              actions={actions}
            />
          )}
          {page === 'settings' && <SettingsPage settings={state.settings} lists={state.lists} agents={state.agents} actions={actions} />}
          {page === 'agents' && <AgentsPage active={active} state={state} actions={actions} />}

          {state.selection && selected && (
            <CardDetails
              key={selected.id}
              card={selected}
              selection={state.selection}
              orchestrations={state.orchestrations}
              projects={state.projects}
              projectFolder={state.lists.find((x) => x.id === (selected.listId ?? selected.orchestrates))?.context.projectFolder ?? null}
              reply={replies[selected.id] ?? ''}
              onReplyChange={(text) => setReplies((x) => ({ ...x, [selected.id]: text }))}
              actions={actions}
            />
          )}
        </div>
      </div>
    </div>
  )
}
