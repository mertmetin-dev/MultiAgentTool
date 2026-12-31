import { expect, test, vi } from 'vitest'
import { EventPublisher, type Operation, type Operations, type RemoteBoard, runOperation, runRemoteOperation } from '../src/main/api'
import { BoardError } from '../src/main/board/boardError'
import type { RemoteApproval } from '../src/main/board/decisions'
import type { BoardEvent } from '../src/shared/types'

const REMOTE: Operation[] = [
  'load', 'getSessions', 'getStepImage', 'create', 'setDone', 'setArchived', 'editText', 'remove', 'start', 'handoff', 'orchestrate', 'reply', 'stop', 'move', 'decide',
  'allowAlways', 'startInList', 'refreshQuotas', 'getSkills'
]
const LOCAL: Operation[] = [
  'setPermission', 'setProjectPermission', 'removeAlways', 'setTool', 'startNew', 'update', 'addList', 'renameList',
  'removeSession', 'removeList', 'setEffort', 'setOrchestrator', 'setMaxAgents', 'setAppearance', 'pickFolder', 'pickAttachments',
  'addAttachments', 'removeAttachment', 'openAttachment', 'getAttachmentThumbnail', 'openStepImage', 'installUpdate',
  'setRemoteEnabled', 'setRemoteBuilds', 'trustNetwork', 'distrustNetwork','openPairing', 'closePairing', 'unpair', 'archiveDone', 'moveList',
  'setListColor', 'setListHidden'
]
const VALUES: Record<string, unknown[]> = {
  getSessions: [1], getStepImage: [1, '0123456789abcdef'], create: [1, 'Task'], setDone: [1, true], setArchived: [1, false], editText: [1, 'Task', null], remove: [1], start: [1, 'opus', ''], handoff: [1, 'opus', ''], orchestrate: [1, ''], reply: [1, 'Go on'], stop: [1], move: [1, 2, 0], decide: [1, true], allowAlways: [1], startInList: [1, 'opus', 'Do it']
}
const EMPTY: Record<string, unknown> = { load: { lists: [], agents: [], cards: [], orchestrations: [] }, getSessions: [], getSkills: [], getStepImage: null }

const boardOf = (getApproval: (id: number) => RemoteApproval, changes: Partial<RemoteBoard> = {}): RemoteBoard =>
  ({ getApproval, isRemoteCard: () => true, canStart: () => true, canAllowAlways: () => true, ...changes })
const isNote = boardOf(() => 'listRequest')

// Every operation only records that it was called.
function fakeOperations(called: string[]): Operations {
  return Object.fromEntries([...REMOTE, ...LOCAL].map((name) => [name, () => {
    called.push(name)
    return EMPTY[name]
  }])) as unknown as Operations
}

test('a remote client reaches only the allowed operations', async () => {
  const called: string[] = []
  const operations = fakeOperations(called)

  for (const name of REMOTE) {
    expect(await runRemoteOperation(operations, isNote, name, VALUES[name] ?? [])).toEqual({ ok: true, value: EMPTY[name] })
  }

  for (const name of [...LOCAL, 'unknown', 'toString', '__proto__']) {
    expect(await runRemoteOperation(operations, isNote, name, [])).toEqual({ ok: false, message: `${name} is not available remotely` })
  }

  expect(called).toEqual(REMOTE)
})

test('values of a remote client are checked before anything runs', async () => {
  const called: string[] = []
  const operations = fakeOperations(called)
  const wrong: [Operation, unknown[]][] = [
    ['load', [1]], ['getSessions', []], ['getSessions', ['1']], ['getSessions', [1.5]], ['getSessions', [-1]], ['getSessions', [null]],
    ['getStepImage', [1]], ['getStepImage', [1, 'not-hex']], ['getStepImage', [1, '../secret.png']], ['getStepImage', [0, '0123456789abcdef']],
    ['create', [1, { trim: 'x' }]], ['create', [1, 'x'.repeat(501)]], ['create', [1, 'Task', '/tmp']],
    ['setDone', [1, 1]], ['setArchived', [1]],
    ['editText', [1, 'Task']], ['editText', [1, 'x'.repeat(501), null]], ['editText', [1, null, 'x'.repeat(20_001)]],
    ['editText', [1, 5, null]], ['editText', [1, 'Task', '', '/tmp']], ['editText', [1, { title: 'x' }, null]],
    ['remove', []], ['remove', ['1']], ['remove', [0]], ['remove', [1, 2]],
    ['start', [1, 'opus']], ['start', [1, ['opus'], '']], ['start', [1, 'opus', 'x'.repeat(20_001)]],
    ['handoff', [1, 'opus']], ['handoff', [1, ['opus'], '']], ['handoff', [1, 'opus', 'x'.repeat(20_001)]],
    ['refreshQuotas', [1]], ['getSkills', ['Claude']],
    ['reply', [1, null]], ['reply', [{ id: 1 }, 'Go on']], ['stop', [Number.MAX_VALUE]],
    ['move', [1, 2]], ['move', [1, 2, -1]], ['move', [1, '2', 0]], ['move', [1, 2, 0.5]],
    ['decide', [1]], ['decide', [1, 'true']], ['decide', ['1', true]], ['decide', [1, true, 'note']],
    ['startInList', [1, 'opus']], ['startInList', ['/tmp', 'opus', 'Task']], ['startInList', [1, 'opus', 'x'.repeat(20_001)]],
    ['startInList', [1, 'opus', 'Task', '/tmp']], ['startInList', [1, 'opus', { prompt: 'Task', access: 'agentsFull' }]]
  ]

  for (const [name, values] of wrong) {
    expect(await runRemoteOperation(operations, isNote, name, values)).toEqual({ ok: false, message: `The values for ${name} are not valid` })
  }

  expect(called).toEqual([])
  expect(await runRemoteOperation(operations, isNote, 'setDone', [1, false])).toEqual({ ok: true })
})

test('a remote client only answers waiting notes and permission requests', async () => {
  const called: string[] = []
  const operations = fakeOperations(called)
  const approvals: RemoteApproval[] = ['note', 'request', 'listRequest', 'local', 'closed']
  const getApproval = boardOf((id) => approvals[id - 1])
  const local = { ok: false, message: 'This approval can only be answered on the computer' }
  const closed = { ok: false, code: 'approvalClosed' }

  for (const isApproved of [true, false]) {
    expect(await runRemoteOperation(operations, getApproval, 'decide', [4, isApproved])).toEqual(local)
    expect(await runRemoteOperation(operations, getApproval, 'decide', [5, isApproved])).toMatchObject(closed)
  }
  for (const id of [1, 2, 4]) {
    expect(await runRemoteOperation(operations, getApproval, 'allowAlways', [id])).toEqual(local)
  }
  expect(await runRemoteOperation(operations, getApproval, 'allowAlways', [5])).toMatchObject(closed)
  expect(called).toEqual([])

  for (const id of [1, 2, 3]) {
    expect(await runRemoteOperation(operations, getApproval, 'decide', [id, true])).toEqual({ ok: true })
  }
  expect(await runRemoteOperation(operations, getApproval, 'allowAlways', [3])).toEqual({ ok: true })
  expect(called).toEqual(['decide', 'decide', 'decide', 'allowAlways'])
})

test('a remote client can not use a card that stays on the computer', async () => {
  const called: string[] = []
  const operations = fakeOperations(called)
  const hidden = boardOf(() => 'local', { isRemoteCard: () => false, canStart: () => false })
  const refusal = { ok: false, message: 'This card can only be used on the computer' }

  for (const name of ['getSessions', 'setDone', 'setArchived', 'editText', 'remove', 'start', 'handoff', 'orchestrate', 'reply', 'stop', 'move']) {
    expect(await runRemoteOperation(operations, hidden, name, VALUES[name])).toEqual(refusal)
  }

  // An orchestrator can be written to, but not started.
  const orchestrator = boardOf(() => 'local', { canStart: () => false })
  expect(await runRemoteOperation(operations, orchestrator, 'start', VALUES.start)).toEqual(refusal)
  expect(called).toEqual([])
})

test('an unexpected error does not tell a remote client about this computer', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const operations = fakeOperations([])
  operations.stop = () => {
    throw new Error('ENOENT: /Users/someone/secret')
  }

  expect(await runRemoteOperation(operations, isNote, 'stop', [1])).toEqual({ ok: false, message: 'stop failed' })
  log.mockRestore()
})

test('the window reaches local operations too', async () => {
  const called: string[] = []

  expect(await runOperation(fakeOperations(called), 'removeList', [1])).toEqual({ ok: true })
  expect(called).toEqual(['removeList'])
})

test('a failed operation is answered as data', async () => {
  const operations = fakeOperations([])
  operations.stop = () => {
    throw new BoardError('cardNotRunning')
  }

  expect(await runRemoteOperation(operations, isNote, 'stop', [1])).toMatchObject({ ok: false, code: 'cardNotRunning' })
})

test('every receiver gets an event, also after one failed or left', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const events = new EventPublisher()
  const first: BoardEvent[] = []
  const last: BoardEvent[] = []
  events.subscribe((event) => first.push(event))
  const leave = events.subscribe(() => {
    throw new Error('gone')
  })
  events.subscribe((event) => last.push(event))

  events.publish({ type: 'cardDeleted', cardId: 1 })
  leave()
  events.publish({ type: 'cardDeleted', cardId: 2 })

  expect(first.map((x) => x.type === 'cardDeleted' && x.cardId)).toEqual([1, 2])
  expect(last).toEqual(first)
  expect(log).toHaveBeenCalledTimes(1)
  log.mockRestore()
})
