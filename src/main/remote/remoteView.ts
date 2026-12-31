// What a phone gets to see. Every field is named here, so a new one does not leave this computer by accident.
import { homedir } from 'node:os'
import type {
  AgentInfo, BoardEvent, BoardList, BoardSnapshot, CardView, Decision, Orchestration, PermissionRequest, ProviderQuota,
  ProviderSkills, SessionHistory, SessionView, SkillInfo, StepView
} from '../../shared/types'
import { isNoteDecision, isPermissionDecision } from '../board/decisions'

export type RemoteList = Pick<BoardList, 'id' | 'name' | 'color' | 'isHidden'> & {
  // Whether the project has a folder an orchestrator can work in.
  canOrchestrate: boolean
}

export type RemoteAgent = Pick<AgentInfo, 'id' | 'name' | 'provider' | 'color' | 'quotaGroup'>

export type RemoteSkill = Pick<SkillInfo, 'name' | 'description' | 'scope' | 'source'>

export interface RemoteProviderSkills {
  provider: string
  color: string
  skills: RemoteSkill[]
}

// A proposal for the notes.
export type RemoteDecision = Pick<Decision, 'id' | 'text'>

// A permission an agent waits for. The target is exactly what an approval opens, so nothing in it is hidden or
// shortened. Apart from decisions, so an older phone app does not take it for a note.
export type RemoteRequest = PermissionRequest & { id: number; reason: string; canAllowAlways: boolean }

// What of the board is open to the phone, see BoardService.
export interface RemoteScope {
  isRemoteCard(cardId: number): boolean
  canAllowAlways(decisionId: number): boolean
}

export type RemoteCard =
  Pick<CardView, 'id' | 'listId' | 'position' | 'title' | 'description' | 'orchestrates' | 'doneAt' | 'archivedAt' | 'session'> & {
    // How many proposals wait for an answer. Those that are in neither list can only be answered on the computer.
    waitingDecisions: number
    decisions: RemoteDecision[]
    requests: RemoteRequest[]
  }

export type RemoteStep = Omit<StepView, 'output'>

export interface RemoteHistory {
  session: SessionView
  steps: RemoteStep[]
}

export interface RemoteSnapshot {
  lists: RemoteList[]
  agents: RemoteAgent[]
  cards: RemoteCard[]
  orchestrations: Orchestration[]
}

export type RemoteEvent =
  | { type: 'lists'; lists: RemoteList[] }
  | { type: 'card'; card: RemoteCard }
  | { type: 'cardDeleted'; cardId: number }
  | { type: 'decisions'; cardId: number; waitingDecisions: number; decisions: RemoteDecision[]; requests: RemoteRequest[] }
  | { type: 'orchestrations'; orchestrations: Orchestration[] }
  | { type: 'session'; session: SessionView }
  | { type: 'step'; step: RemoteStep }
  | ({ type: 'quota' } & ProviderQuota)

// Their input is a proposal that waits for the user, with commands, addresses and paths.
const PROPOSALS = ['propose_decision', 'propose_connection', 'request_permission']

export function toRemoteSnapshot({ lists, agents, cards, orchestrations }: BoardSnapshot, scope: RemoteScope): RemoteSnapshot {
  return {
    lists: lists.map(toRemoteList),
    agents: agents.map(({ id, name, provider, color, quotaGroup }) => ({
      id, name, provider, color, ...(quotaGroup && { quotaGroup })
    })),
    cards: cards.filter((x) => scope.isRemoteCard(x.id)).map((x) => toRemoteCard(x, scope)),
    orchestrations: orchestrations.map(toRemoteOrchestration)
  }
}

export function toRemoteSkills(groups: ProviderSkills[]): RemoteProviderSkills[] {
  return groups.map(({ provider, color, skills }) => ({
    provider,
    color,
    skills: skills.map(({ name, description, scope, source }) => ({
      name,
      description: hideSecrets(hideHome(description)),
      scope,
      source
    }))
  }))
}

export function toRemoteHistory(history: SessionHistory[]): RemoteHistory[] {
  return history.map(({ session, steps }) => ({ session: toRemoteSession(session), steps: steps.map(toRemoteStep) }))
}

// Null for events that stay on this computer.
export function toRemoteEvent(event: BoardEvent, scope: RemoteScope): RemoteEvent | null {
  switch (event.type) {
    case 'lists':
      return { type: 'lists', lists: event.lists.map(toRemoteList) }
    case 'card':
    // The phone only shows what the card says, so it needs no event of its own.
    case 'sessionDeleted':
      // A card can stop being open to the phone, such as the orchestrator of a removed list.
      return scope.isRemoteCard(event.card.id)
        ? { type: 'card', card: toRemoteCard(event.card, scope) }
        : { type: 'cardDeleted', cardId: event.card.id }
    case 'cardDeleted':
      return { type: 'cardDeleted', cardId: event.cardId }
    case 'decisions':
      return scope.isRemoteCard(event.cardId) ? {
        type: 'decisions', cardId: event.cardId, waitingDecisions: event.decisions.length,
        decisions: toRemoteDecisions(event.decisions), requests: toRemoteRequests(event.decisions, scope)
      } : null
    case 'orchestrations':
      return { type: 'orchestrations', orchestrations: event.orchestrations.map(toRemoteOrchestration) }
    case 'session':
      return scope.isRemoteCard(event.session.cardId) ? { type: 'session', session: toRemoteSession(event.session) } : null
    case 'step':
      return scope.isRemoteCard(event.step.cardId) ? { type: 'step', step: toRemoteStep(event.step) } : null
    case 'quota':
      return {
        type: 'quota', provider: event.provider, isFailed: event.isFailed,
        windows: event.windows.map(({ name, utilization, resets, readAt, group }) => ({
          name, utilization, resets, readAt, ...(group && { group })
        }))
      }
    case 'projects':
    case 'attachments':
    case 'settings':
    case 'update':
    case 'remote':
      return null
  }
}

function toRemoteList({ id, name, color, isHidden, context }: BoardList): RemoteList {
  return { id, name, color, isHidden, canOrchestrate: context.folder !== null && context.missingFolder === null }
}

function toRemoteCard({
  id, listId, position, title, description, orchestrates, doneAt, archivedAt, session, decisions
}: CardView, scope: RemoteScope): RemoteCard {
  return {
    id, listId, position, title, description, orchestrates, doneAt, archivedAt,
    session: session && toRemoteSession(session), waitingDecisions: decisions.length, decisions: toRemoteDecisions(decisions),
    requests: toRemoteRequests(decisions, scope)
  }
}

function toRemoteRequests(decisions: Decision[], scope: RemoteScope): RemoteRequest[] {
  return decisions.filter(isPermissionDecision).map(({ id, text, permission }) => {
    const { action, target, isPrefix } = permission!
    return {
      id, reason: hideSecrets(hideHome(text)), action, target, ...(isPrefix && { isPrefix }),
      canAllowAlways: scope.canAllowAlways(id)
    }
  })
}

function toRemoteDecisions(decisions: Decision[]): RemoteDecision[] {
  return decisions.filter(isNoteDecision).map(({ id, text }) => ({ id, text: hideSecrets(hidePaths(text)) }))
}

function toRemoteSession({
  id, cardId, agentId, agentName, state, error, startedAt, endedAt, inputTokens, outputTokens, canContinue
}: SessionView): SessionView {
  return {
    id, cardId, agentId, agentName, state, error: error && hideHome(error), startedAt, endedAt, inputTokens, outputTokens, canContinue
  }
}

// The output of tools is left out, because it holds whole files and what commands print.
function toRemoteStep({ cardId, sessionId, key, parentKey, kind, state, title, body, images }: StepView): RemoteStep {
  return {
    cardId, sessionId, key, parentKey, kind, state,
    // For steps of the user, the title is the folder of the notes.
    title: kind === 'user' ? '' : hideHome(title),
    body: PROPOSALS.some((x) => title.endsWith(x)) ? '' : hideHome(body),
    ...(images && images.length > 0 && { images: images.map(({ id, name }) => ({ id, name })) })
  }
}

function toRemoteOrchestration({ listId, cardId, isBusy, tasks, delegations }: Orchestration): Orchestration {
  return {
    listId, cardId, isBusy,
    tasks: tasks.map(({ cardId, state, agentId, waitsFor, delegatedFrom }) => ({
      cardId, state, agentId, waitsFor,
      ...(delegatedFrom && { delegatedFrom: { listId: delegatedFrom.listId, cardId: delegatedFrom.cardId } })
    })),
    delegations: delegations.map(({ cardId, listId, fromCardId, state }) => ({ cardId, listId, fromCardId, state }))
  }
}

// The path of an attached file, or of the folder with those of a card, as agents get it, see AttachmentStore.
const ATTACHMENT_PATH = /(?:~|(?<![\w.~-])\/)[^\n"'`;&|<>]*?\/attachments\/\d+(?:\/[0-9a-f]{8}-[\w.-]+|(?![\w/-]))/g

// An absolute path or one in the home folder, also with a few spaces in the name of a folder. Addresses of web pages and
// paths inside a project stay.
const LOCAL_PATH =
  /(?:file:\/\/|~(?=\/)|(?<![\p{L}\p{N}_.~/-]))\/(?!\/)[^\s"'`<>|;,()]+(?:(?: [^\s"'`<>|;,()/~]+){0,2}\/[^\s"'`<>|;,()]*)*(?<![.:!?])/gu
// Keys and tokens with a known shape, and what follows a word such as "password".
const SECRETS = [
  /\b(?:sk-|ghp_|gho_|ghs_|github_pat_|glpat-|xox[abprs]-|AIza|AKIA|ya29\.|eyJ)[\w.-]{10,}/g,
  /(?<=\bBearer )[\w.~+/=-]{8,}/g,
  /(?<=(?:password|passwd|token|secret|api[ _-]?key|şifre|parola)["']?\s*[:=]\s*)[^\s"',;]+/giu,
  /(?<=:\/\/)[^\s/@]+:[^\s/@]+(?=@)/g
]

// The text of a note is shown to be approved, so it names no folder of this computer at all.
function hidePaths(text: string): string {
  return hideHome(text).replace(LOCAL_PATH, '(path)')
}

// Only catches what looks like one. A secret written as ordinary words is not found.
function hideSecrets(text: string): string {
  return SECRETS.reduce((result, pattern) => result.replace(pattern, '(secret)'), text)
}

// Paths in the text of agents would name the user of this computer, or show where attached files are.
function hideHome(text: string): string {
  return text.replaceAll(homedir(), '~').replace(ATTACHMENT_PATH, '(attachment)')
}
