import { Bot, Settings, Sparkles, SquareKanban, SquarePen, X } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { DEFAULT_APPEARANCE } from '../../shared/types'
import { AgentsPage, isActive } from './AgentsPage'
import { BoardPage, type PendingStart } from './BoardPage'
import { CardDetails } from './CardDetails'
import { emptySession, NewSessionPage } from './NewSessionPage'
import { NetworkQuestion } from './RemoteSection'
import { SettingsPage } from './SettingsPage'
import { SkillsPage } from './SkillsPage'
import { UsageBars } from './UsageBars'
import { useBoard } from './useBoard'

type Page = 'new' | 'board' | 'agents' | 'skills' | 'settings'

const PAGE_TITLES: Record<Page, string> = {
  new: 'Yeni session', board: 'Yapılacaklar', agents: 'Ajanlar', skills: 'Skiller', settings: 'Ayarlar'
}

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

  useEffect(() => {
    const appearance = state.settings?.appearance
    if (!appearance) {
      return
    }

    const root = document.documentElement
    if (appearance.theme === DEFAULT_APPEARANCE.theme) {
      delete root.dataset.theme
    } else {
      root.dataset.theme = appearance.theme
    }

    if (appearance.accent === DEFAULT_APPEARANCE.accent) {
      delete root.dataset.accent
    } else {
      root.dataset.accent = appearance.accent
    }
  }, [state.settings?.appearance])

  // Dropping a file outside an attachment drop zone must not navigate the window away.
  useEffect(() => {
    function preventFileDrop(event: globalThis.DragEvent) {
      if (event.dataTransfer?.types.includes('Files')) {
        event.preventDefault()
      }
    }

    window.addEventListener('dragover', preventFileDrop)
    window.addEventListener('drop', preventFileDrop)
    return () => {
      window.removeEventListener('dragover', preventFileDrop)
      window.removeEventListener('drop', preventFileDrop)
    }
  }, [])

  async function startSession() {
    setIsStarting(true)
    if (await actions.startNew(newSession)) {
      setNewSession((x) => ({ ...x, prompt: '', access: 'readOnly' }))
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
        <div className="menuNav">
          {renderMenuItem('new', <SquarePen size={17} />)}
          {renderMenuItem('board', <SquareKanban size={17} />)}
          {renderMenuItem('agents', <Bot size={17} />, active.length)}
          {renderMenuItem('skills', <Sparkles size={17} />)}
        </div>
        <div className="menuFooter">
          <UsageBars agents={state.agents} quotas={state.quotas} isLoaded={state.isLoaded} onRefresh={actions.refreshQuotas} />
          {renderMenuItem('settings', <Settings size={17} />)}
        </div>
      </nav>

      <div className="content">
        <header className="header">
          <h2>{PAGE_TITLES[page]}</h2>
        </header>

        {message && (
          <div className="message" role="alert">
            <span>{message}</span>
            <button className="plain round" onClick={actions.clearMessage} aria-label="Mesajı kapat"><X size={15} /></button>
          </div>
        )}

        {state.remote.networkToConfirm && <NetworkQuestion network={state.remote.networkToConfirm} actions={actions} />}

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
          {page === 'settings' && (
            <SettingsPage
              settings={state.settings} lists={state.lists} agents={state.agents} update={state.update} remote={state.remote}
              actions={actions}
            />
          )}
          {page === 'agents' && <AgentsPage active={active} state={state} actions={actions} />}
          {page === 'skills' && <SkillsPage onLoad={actions.getSkills} />}

          {state.selection && selected && (
            <CardDetails
              key={selected.id}
              card={selected}
              cards={state.cards}
              lists={state.lists}
              agents={state.agents}
              quotas={state.quotas}
              selection={state.selection}
              orchestrations={state.orchestrations}
              projects={state.projects}
              listFolder={state.lists.find((x) => x.id === (selected.listId ?? selected.orchestrates))?.context.folder ?? null}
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
