// What the main process offers its clients. It does not use Electron, so every kind of client can share it.
import type { BoardApi, BoardEvent, BoardSnapshot, ProviderSkills, Result, SessionHistory } from '../shared/types'
import { BoardError } from './board/boardError'
import type { RemoteApproval } from './board/decisions'
import { isStepImageId } from './board/stepImages'
import { type RemoteScope, toRemoteHistory, toRemoteSkills, toRemoteSnapshot } from './remote/remoteView'

export type Operation = Exclude<keyof BoardApi, 'platform' | 'onEvent' | 'getPathForFile'>

type Value<Name extends Operation> = Awaited<ReturnType<BoardApi[Name]>> extends Result<infer T> ? T : never

export type Operations = {
  [Name in Operation]: (...values: Parameters<BoardApi[Name]>) => Value<Name> | Promise<Value<Name>>
}

// Which operations a client on another device may use. Every operation has to be named here, so a new one does not
// become remote by accident. Keep it local when it widens what agents may do, changes this computer or deletes
// something for good. move, remove and the answers to notes and permission requests are exceptions the user decided on.
const ACCESS = {
  load: 'remote',
  getSessions: 'remote',
  create: 'remote',
  setDone: 'remote',
  setArchived: 'remote',
  // Only the title and the description. The folder of a card can only be chosen with update.
  editText: 'remote',
  remove: 'remote',
  // Agents started this way get the permissions that are already set, and no more. Unless the user allows it on the
  // computer, they can not build or test either, see RemoteBoard for the cards this works on.
  start: 'remote',
  // Stops a running agent first and starts a fresh session on another agent, keeping the card's folder and limits.
  handoff: 'remote',
  orchestrate: 'remote',
  reply: 'remote',
  stop: 'remote',
  // The same as create and start, in one step. A list, an agent and a text, never a folder or an access.
  startInList: 'remote',
  // A card takes the folder, the permissions and the MCP servers of its list, so moving it can give its next agent
  // more than before. It stays within what the user has already set for the lists.
  move: 'remote',
  // For notes and permission requests, see runRemoteOperation. Approvals that connect MCP servers are only given on the
  // computer.
  decide: 'remote',
  // Saves the permission for the list, as on the computer. It can only be taken back there.
  allowAlways: 'remote',
  // Read-only quota check; uses the cache when fresh.
  refreshQuotas: 'remote',
  // Read-only list of skills without local file paths.
  getSkills: 'remote',
  // Read-only image referenced in an agent message of the card, looked up by opaque id.
  getStepImage: 'remote',

  setPermission: 'local',
  setProjectPermission: 'local',
  removeAlways: 'local',
  setTool: 'local',
  // A session or a card can name any folder to work in.
  startNew: 'local',
  update: 'local',
  // The name of a list decides which folder and which MCP servers its agents get, and a card takes those of its list.
  addList: 'local',
  renameList: 'local',
  // The phone works with cards. The lists, and what concerns a whole list, stay with the computer.
  moveList: 'local',
  setListColor: 'local',
  setListHidden: 'local',
  archiveDone: 'local',
  // Deleted for good (only deleting a card is open remotely).
  removeSession: 'local',
  removeList: 'local',
  // Settings and things of this computer.
  setEffort: 'local',
  setOrchestrator: 'local',
  setMaxAgents: 'local',
  setAppearance: 'local',
  pickFolder: 'local',
  pickAttachments: 'local',
  addAttachments: 'local',
  removeAttachment: 'local',
  openAttachment: 'local',
  getAttachmentThumbnail: 'local',
  openStepImage: 'local',
  installUpdate: 'local',
  // A phone must not let another one in, keep itself in, choose the networks, or widen what its agents may run.
  setRemoteEnabled: 'local',
  setRemoteBuilds: 'local',
  trustNetwork: 'local',
  distrustNetwork: 'local',
  openPairing: 'local',
  closePairing: 'local',
  unpair: 'local'
} as const satisfies Record<Operation, 'remote' | 'local'>

type RemoteOperation = { [Name in Operation]: (typeof ACCESS)[Name] extends 'remote' ? Name : never }[Operation]

type Check = (value: unknown) => boolean

const MAX_TITLE_LENGTH = 500
const MAX_TEXT_LENGTH = 20_000

const isId: Check = (value) => Number.isSafeInteger(value) && Number(value) > 0
const isIndex: Check = (value) => Number.isSafeInteger(value) && Number(value) >= 0
const isFlag: Check = (value) => typeof value === 'boolean'
const isTextUpTo = (length: number): Check => (value) => typeof value === 'string' && value.length <= length
const isTitle = isTextUpTo(MAX_TITLE_LENGTH)
const isText = isTextUpTo(MAX_TEXT_LENGTH)
const orNull = (check: Check): Check => (value) => value === null || check(value)

// The values of every remote operation. TypeScript only checks those of the window.
const VALUES: Record<RemoteOperation, Check[]> = {
  load: [],
  getSessions: [isId],
  create: [isId, isTitle],
  setDone: [isId, isFlag],
  setArchived: [isId, isFlag],
  editText: [isId, orNull(isTitle), orNull(isText)],
  remove: [isId],
  start: [isId, isTextUpTo(100), isText],
  handoff: [isId, isTextUpTo(100), isText],
  orchestrate: [isId, isText],
  reply: [isId, isText],
  stop: [isId],
  startInList: [isId, isTextUpTo(100), isText],
  move: [isId, isId, isIndex],
  decide: [isId, isFlag],
  allowAlways: [isId],
  refreshQuotas: [],
  getSkills: [],
  getStepImage: [isId, isStepImageId]
}

// What a client on another device needs to know about the board.
export interface RemoteBoard extends RemoteScope {
  getApproval(id: number): RemoteApproval
  canStart(cardId: number): boolean
}

// Their first value is a card.
const CARD_OPERATIONS: RemoteOperation[] = [
  'getSessions', 'getStepImage', 'setDone', 'setArchived', 'editText', 'remove', 'start', 'handoff', 'orchestrate', 'reply', 'stop', 'move'
]

// Errors are sent as data, see Result.
export async function runOperation(operations: Operations, name: Operation, values: unknown[]): Promise<Result<unknown>> {
  try {
    const action = operations[name] as (...values: unknown[]) => unknown
    return { ok: true, value: await action(...values) }
  } catch (error) {
    if (error instanceof BoardError) {
      return { ok: false, code: error.code, message: error.message }
    }

    console.error(`${name} failed`, error)
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

// The only way in for a client on another device. It takes any name and any values, because they come from outside.
// The board looks up what is stored. Nothing waits between that and the answer, so a request is answered only once.
export async function runRemoteOperation(
  operations: Operations, board: RemoteBoard, name: string, values: unknown[]
): Promise<Result<unknown>> {
  if (!isRemote(name)) {
    return { ok: false, message: `${name} is not available remotely` }
  }

  const checks = VALUES[name]
  if (values.length !== checks.length || !checks.every((check, i) => check(values[i]))) {
    return { ok: false, message: `The values for ${name} are not valid` }
  }

  if (CARD_OPERATIONS.includes(name)) {
    const cardId = values[0] as number
    if (!(name === 'start' ? board.canStart(cardId) : board.isRemoteCard(cardId))) {
      return { ok: false, message: 'This card can only be used on the computer' }
    }
  }

  if (name === 'decide' || name === 'allowAlways') {
    const approval = board.getApproval(values[0] as number)
    if (approval === 'closed') {
      return { ok: false, code: 'approvalClosed', message: 'This approval does not wait for an answer' }
    }

    if (approval === 'local' || (name === 'allowAlways' && approval !== 'listRequest')) {
      return { ok: false, message: 'This approval can only be answered on the computer' }
    }
  }

  const result = await runOperation(operations, name, values)
  if (!result.ok) {
    // Other errors can name files of this computer. They are in the log.
    return result.code ? result : { ok: false, message: `${name} failed` }
  }

  return { ok: true, value: toRemoteValue(name, result.value, board) }
}

function isRemote(name: string): name is RemoteOperation {
  return Object.hasOwn(ACCESS, name) && ACCESS[name as Operation] === 'remote'
}

// Every other operation answers with nothing.
function toRemoteValue(name: RemoteOperation, value: unknown, scope: RemoteScope): unknown {
  switch (name) {
    case 'load':
      return toRemoteSnapshot(value as BoardSnapshot, scope)
    case 'getSessions':
      return toRemoteHistory(value as SessionHistory[])
    case 'getSkills':
      return toRemoteSkills(value as ProviderSkills[])
    case 'getStepImage':
      return value
    default:
      return undefined
  }
}

// Sends every event to everyone who listens, such as the window.
export class EventPublisher {
  private readonly receivers = new Set<(event: BoardEvent) => void>()

  // Returns how to stop listening.
  subscribe(receiver: (event: BoardEvent) => void): () => void {
    this.receivers.add(receiver)
    return () => {
      this.receivers.delete(receiver)
    }
  }

  readonly publish = (event: BoardEvent): void => {
    for (const receiver of this.receivers) {
      // The others still get the event.
      try {
        receiver(event)
      } catch (error) {
        console.error(`Sending a ${event.type} event failed`, error)
      }
    }
  }
}
