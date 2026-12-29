import { useEffect, useReducer, useRef, useState } from 'react'
import type {
  AppearanceSettings, CardInput, Effort, GitPermission, ListColor, PermissionChoice, Permissions, Result, SessionInput
} from '../../shared/types'
import { type BoardState, boardReducer, emptyBoard, toInput } from './boardState'
import { describeError } from './texts'

export interface BoardActions {
  addList(name: string, createFolder: boolean): Promise<boolean>
  renameList(listId: number, name: string): Promise<boolean>
  setListColor(listId: number, color: ListColor | null): Promise<boolean>
  moveList(listId: number, index: number): Promise<boolean>
  removeList(listId: number): Promise<boolean>
  addCard(listId: number, title: string): Promise<boolean>
  move(cardId: number, listId: number, index: number): Promise<void>
  setDone(cardId: number, isDone: boolean): Promise<void>
  setArchived(cardId: number, isArchived: boolean): Promise<void>
  archiveDone(listId: number): Promise<void>
  start(cardId: number, agentId: string, note: string): Promise<boolean>
  orchestrate(cardId: number, note: string): Promise<boolean>
  // Starts a session without a card on the board and opens it.
  startNew(input: SessionInput): Promise<boolean>
  select(cardId: number): Promise<void>
  closeCard(): Promise<void>
  edit(edits: Partial<CardInput>): void
  save(): Promise<boolean>
  remove(cardId: number): Promise<boolean>
  reply(cardId: number, text: string): Promise<boolean>
  stop(cardId: number): Promise<boolean>
  decide(decisionId: number, isApproved: boolean): Promise<boolean>
  // Returns null when the user picks nothing.
  pickFolder(): Promise<string | null>
  setAppearance(appearance: Partial<AppearanceSettings>): Promise<boolean>
  setPermission(name: keyof Permissions, isOpen: boolean): Promise<boolean>
  setProjectPermission(listId: number, name: GitPermission, choice: PermissionChoice): Promise<boolean>
  setEffort(agentId: string, effort: Effort): Promise<boolean>
  setTool(server: string, tool: string, isOpen: boolean): Promise<boolean>
  setOrchestrator(listId: number, agentId: string): Promise<boolean>
  setMaxAgents(count: number): Promise<boolean>
  refreshQuotas(): Promise<void>
  installUpdate(): Promise<void>
  clearMessage(): void
}

export function useBoard(): { state: BoardState; message: string; actions: BoardActions } {
  const [state, dispatch] = useReducer(boardReducer, emptyBoard)
  const [message, setMessage] = useState('')
  // A card to open as soon as it is known. The answer to a call can arrive before the events it caused.
  const [cardToOpen, setCardToOpen] = useState<number | null>(null)
  const latest = useRef(state)
  latest.current = state

  // Asks the main process and shows the reason when it refuses.
  async function request<T>(call: Promise<Result<T>>): Promise<{ value: T } | null> {
    setMessage('')
    const result = await call
    if (result.ok) {
      return { value: result.value }
    }

    setMessage(describeError(result))
    return null
  }

  useEffect(() => {
    const unsubscribe = window.board.onEvent((event) => dispatch({ type: 'event', event }))
    void request(window.board.load()).then((x) => x && dispatch({ type: 'loaded', snapshot: x.value }))
    return unsubscribe
  }, [])

  useEffect(() => {
    if (cardToOpen !== null && state.cards[cardToOpen]) {
      setCardToOpen(null)
      void select(cardToOpen)
    }
  }, [cardToOpen, state.cards])

  // Returns false when the board refused the changes.
  async function save(): Promise<boolean> {
    const { selection, cards } = latest.current
    if (!selection) {
      return true
    }

    const { edits, cardId } = selection
    const card = cards[cardId]
    const saved = toInput(card)
    const changed = edits.title !== saved.title || edits.description !== saved.description
      || edits.folder !== saved.folder
    return !changed || card.session?.state === 'running' || (await request(window.board.update(cardId, edits))) !== null
  }

  async function saveIfOpen(cardId: number): Promise<boolean> {
    return cardId !== latest.current.selection?.cardId || save()
  }

  async function select(cardId: number): Promise<void> {
    if (cardId === latest.current.selection?.cardId || !(await save())) {
      return
    }

    dispatch({ type: 'selected', cardId })
    const history = await request(window.board.getSessions(cardId))
    if (history) {
      dispatch({ type: 'historyRead', cardId, history: history.value })
    }
  }

  const actions: BoardActions = {
    save,
    addList: async (name, createFolder) => (await request(window.board.addList(name, createFolder))) !== null,
    renameList: async (listId, name) => (await request(window.board.renameList(listId, name))) !== null,
    setListColor: async (listId, color) => (await request(window.board.setListColor(listId, color))) !== null,
    moveList: async (listId, index) => (await request(window.board.moveList(listId, index))) !== null,
    removeList: async (listId) => (await request(window.board.removeList(listId))) !== null,
    addCard: async (listId, title) =>
      (await request(window.board.create(listId, title))) !== null,
    move: async (cardId, listId, index) => {
      // The board answers with the saved card, which would replace unsaved changes.
      if (await saveIfOpen(cardId)) {
        await request(window.board.move(cardId, listId, index))
      }
    },
    setDone: async (cardId, isDone) => {
      if (await saveIfOpen(cardId)) {
        await request(window.board.setDone(cardId, isDone))
      }
    },
    setArchived: async (cardId, isArchived) => {
      if (await saveIfOpen(cardId)) {
        await request(window.board.setArchived(cardId, isArchived))
      }
    },
    archiveDone: async (listId) => {
      if (await save()) {
        await request(window.board.archiveDone(listId))
      }
    },
    // The agent should get what is written in the open card, not the version saved before.
    start: async (cardId, agentId, note) =>
      (await saveIfOpen(cardId)) && (await request(window.board.start(cardId, agentId, note))) !== null,
    orchestrate: async (cardId, note) => (await saveIfOpen(cardId)) && (await request(window.board.orchestrate(cardId, note))) !== null,
    startNew: async (input) => {
      const started = await request(window.board.startNew(input))
      if (started) {
        setCardToOpen(started.value)
      }

      return started !== null
    },
    select,
    closeCard: async () => {
      if (await save()) {
        dispatch({ type: 'selected', cardId: null })
      }
    },
    edit: (edits) => dispatch({ type: 'edited', edits }),
    remove: async (cardId) => (await request(window.board.remove(cardId))) !== null,
    reply: async (cardId, text) => (await request(window.board.reply(cardId, text))) !== null,
    stop: async (cardId) => (await request(window.board.stop(cardId))) !== null,
    decide: async (decisionId, isApproved) => (await request(window.board.decide(decisionId, isApproved))) !== null,
    pickFolder: async () => {
      const folder = (await request(window.board.pickFolder()))?.value
      if (folder) {
        dispatch({ type: 'projectAdded', folder })
      }

      return folder ?? null
    },
    setAppearance: async (appearance) => (await request(window.board.setAppearance(appearance))) !== null,
    setPermission: async (name, isOpen) => (await request(window.board.setPermission(name, isOpen))) !== null,
    setProjectPermission: async (listId, name, choice) =>
      (await request(window.board.setProjectPermission(listId, name, choice))) !== null,
    setEffort: async (agentId, effort) => (await request(window.board.setEffort(agentId, effort))) !== null,
    setTool: async (server, tool, isOpen) => (await request(window.board.setTool(server, tool, isOpen))) !== null,
    setOrchestrator: async (listId, agentId) => (await request(window.board.setOrchestrator(listId, agentId))) !== null,
    setMaxAgents: async (count) => (await request(window.board.setMaxAgents(count))) !== null,
    refreshQuotas: async () => {
      await request(window.board.refreshQuotas())
    },
    // The update restarts the app, so the open card is saved first.
    installUpdate: async () => {
      if (await save()) {
        await request(window.board.installUpdate())
      }
    },
    clearMessage: () => setMessage('')
  }

  return { state, message, actions }
}
