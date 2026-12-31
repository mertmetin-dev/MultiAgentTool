import type {
  AgentInfo, BoardEvent, BoardList, BoardSnapshot, CardInput, CardView, Orchestration, ProviderQuota, RemoteState, SessionHistory,
  SessionView, Settings, StepView, UpdateState
} from '../../shared/types'
import { describeStep } from './texts'

// The open card, with the changes that are not saved yet.
export interface Selection {
  cardId: number
  edits: CardInput
  // Null while the stored sessions are being read.
  history: SessionHistory[] | null
  // Steps that arrive in the meantime.
  pendingSteps: StepView[]
}

export interface BoardState {
  isLoaded: boolean
  lists: BoardList[]
  agents: AgentInfo[]
  projects: string[]
  listNames: string[]
  cards: Record<number, CardView>
  // Card ids of every list, from top to bottom.
  order: Record<number, number[]>
  currentSteps: Record<number, string>
  // By the name of the provider.
  quotas: Record<string, ProviderQuota>
  orchestrations: Orchestration[]
  // Null until the board is loaded.
  settings: Settings | null
  update: UpdateState
  remote: RemoteState
  selection: Selection | null
}

export type BoardAction =
  | { type: 'loaded'; snapshot: BoardSnapshot }
  | { type: 'event'; event: BoardEvent }
  | { type: 'selected'; cardId: number | null }
  | { type: 'edited'; edits: Partial<CardInput> }
  | { type: 'historyRead'; cardId: number; history: SessionHistory[] }
  | { type: 'projectAdded'; folder: string }

export const emptyBoard: BoardState = {
  isLoaded: false, lists: [], agents: [], projects: [], listNames: [], cards: {}, order: {}, currentSteps: {}, quotas: {}, orchestrations: [], settings: null, selection: null,
  update: { phase: 'unavailable', failure: null, output: '', source: '' },
  remote: {
    isEnabled: false, allowsBuilds: false, problem: null, networks: [], networkToConfirm: null, trustedNetworks: [], addresses: [],
    pairingEndsAt: null, device: null, isConnected: false
  }
}

export function boardReducer(state: BoardState, action: BoardAction): BoardState {
  switch (action.type) {
    case 'loaded': {
      const { cards, ...board } = action.snapshot
      return cards.reduce(placeCard, { ...emptyBoard, ...board, isLoaded: true })
    }

    case 'event':
      return state.isLoaded ? applyEvent(state, action.event) : state

    case 'selected': {
      const card = action.cardId === null ? undefined : state.cards[action.cardId]
      return { ...state, selection: card ? { cardId: card.id, edits: toInput(card), history: null, pendingSteps: [] } : null }
    }

    case 'edited':
      return state.selection
        ? { ...state, selection: { ...state.selection, edits: { ...state.selection.edits, ...action.edits } } }
        : state

    case 'historyRead': {
      const { selection } = state
      if (selection?.cardId !== action.cardId) {
        return state
      }

      const session = state.cards[action.cardId].session
      const history = session ? applySession(action.history, session) : action.history
      return {
        ...state,
        selection: { ...selection, history: selection.pendingSteps.reduce(applyStep, history), pendingSteps: [] }
      }
    }

    case 'projectAdded':
      return state.projects.includes(action.folder) ? state : { ...state, projects: [...state.projects, action.folder] }
  }
}

export function toInput({ title, description, folder }: CardView): CardInput {
  return { title, description, folder }
}

function applyEvent(state: BoardState, event: BoardEvent): BoardState {
  switch (event.type) {
    case 'lists':
      return { ...state, lists: event.lists }

    case 'projects':
      return { ...state, projects: event.projects, listNames: event.listNames }

    case 'settings':
      return { ...state, settings: state.settings && { ...state.settings, ...event.settings } }

    case 'orchestrations':
      return { ...state, orchestrations: event.orchestrations }

    case 'update':
      return { ...state, update: event.update }

    case 'remote':
      return { ...state, remote: event.remote }

    case 'card': {
      const next = placeCard(state, event.card)
      return next.selection?.cardId === event.card.id
        ? { ...next, selection: { ...next.selection, edits: mergeEdits(next.selection.edits, state.cards[event.card.id], event.card) } }
        : next
    }

    case 'decisions': {
      const card = state.cards[event.cardId]
      return card ? { ...state, cards: { ...state.cards, [card.id]: { ...card, decisions: event.decisions } } } : state
    }

    case 'attachments': {
      const card = state.cards[event.cardId]
      return card ? { ...state, cards: { ...state.cards, [card.id]: { ...card, attachments: event.attachments } } } : state
    }

    case 'cardDeleted': {
      const { [event.cardId]: _, ...cards } = state.cards
      return {
        ...state,
        cards,
        order: withoutCard(state.order, event.cardId),
        selection: state.selection?.cardId === event.cardId ? null : state.selection
      }
    }

    case 'sessionDeleted': {
      const { card, sessionId } = event
      const { [card.id]: _, ...currentSteps } = state.currentSteps
      const next = { ...state, cards: { ...state.cards, [card.id]: card }, currentSteps }
      const { selection } = next
      return selection?.cardId === card.id && selection.history
        ? { ...next, selection: { ...selection, history: selection.history.filter((x) => x.session.id !== sessionId) } }
        : next
    }

    case 'session': {
      const { session } = event
      const card = state.cards[session.cardId]
      if (!card) {
        return state
      }

      const next = { ...state, cards: { ...state.cards, [card.id]: { ...card, session } } }
      return next.selection?.cardId === card.id && next.selection.history
        ? { ...next, selection: { ...next.selection, history: applySession(next.selection.history, session) } }
        : next
    }

    case 'step': {
      const { step } = event
      const { selection } = state
      const next = step.kind === 'user'
        ? state
        : { ...state, currentSteps: { ...state.currentSteps, [step.cardId]: describeStep(step) } }
      if (selection?.cardId !== step.cardId) {
        return next
      }

      return {
        ...next,
        selection: selection.history
          ? { ...selection, history: applyStep(selection.history, step) }
          : { ...selection, pendingSteps: [...selection.pendingSteps, step] }
      }
    }

    case 'quota': {
      const { type: _, ...quota } = event
      return { ...state, quotas: { ...state.quotas, [quota.provider]: quota } }
    }
  }
}

// A change from elsewhere, such as from the phone, must not replace what the user is typing.
function mergeEdits(edits: CardInput, before: CardView, after: CardView): CardInput {
  return {
    title: edits.title === before.title ? after.title : edits.title,
    description: edits.description === before.description ? after.description : edits.description,
    folder: edits.folder === before.folder ? after.folder : edits.folder
  }
}

function placeCard(state: BoardState, card: CardView): BoardState {
  const cards = { ...state.cards, [card.id]: card }
  const order = withoutCard(state.order, card.id)
  // Archived cards are not part of the list.
  if (card.listId === null || card.archivedAt !== null) {
    return { ...state, cards, order }
  }

  const ids = order[card.listId] ?? []
  return {
    ...state,
    cards,
    order: { ...order, [card.listId]: ids.toSpliced(card.position, 0, card.id) }
  }
}

function withoutCard(order: Record<number, number[]>, cardId: number): Record<number, number[]> {
  return Object.fromEntries(Object.entries(order).map(([listId, ids]) => [listId, ids.filter((x) => x !== cardId)]))
}

function applySession(history: SessionHistory[], session: SessionView): SessionHistory[] {
  return history.some((x) => x.session.id === session.id)
    ? history.map((x) => (x.session.id === session.id ? { ...x, session } : x))
    : [...history, { session, steps: [] }]
}

function applyStep(history: SessionHistory[], step: StepView): SessionHistory[] {
  return history.map((x) => {
    if (x.session.id !== step.sessionId) {
      return x
    }

    const index = x.steps.findIndex((s) => s.key === step.key)
    return { ...x, steps: index < 0 ? [...x.steps, step] : x.steps.with(index, step) }
  })
}
