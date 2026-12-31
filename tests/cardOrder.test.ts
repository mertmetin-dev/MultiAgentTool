import { expect, test } from 'vitest'
import { mapDropIndex, sortCardsByStatus, statusSortRank } from '../src/renderer/src/cardOrder'
import type { CardView, Decision, Orchestration, SessionState, SessionView } from '../src/shared/types'

function session(cardId: number, state: SessionState): SessionView {
  return {
    id: cardId * 10,
    cardId,
    agentId: 'claude',
    agentName: 'Claude',
    state,
    error: null,
    startedAt: '2026-12-30T00:00:00.000Z',
    endedAt: state === 'running' ? null : '2026-12-30T00:01:00.000Z',
    inputTokens: 0,
    outputTokens: 0,
    canContinue: true
  }
}

function decision(id: number): Decision {
  return { id, project: 'Demo', text: 'Approve?', connection: null, permission: null }
}

function card(id: number, overrides: Partial<CardView> = {}): CardView {
  return {
    id,
    title: `Card ${id}`,
    description: '',
    folder: null,
    listId: 1,
    position: id,
    orchestrates: null,
    doneAt: null,
    archivedAt: null,
    session: null,
    decisions: [],
    attachments: [],
    ...overrides
  }
}

test('statusSortRank orders running, waiting, queued, failed/stopped, finished, then no status', () => {
  expect(statusSortRank({ label: 'Çalışıyor', look: 'running', isRunning: true })).toBe(0)
  expect(statusSortRank({ label: 'Cevap bekliyor', look: 'waiting', isRunning: false })).toBe(1)
  expect(statusSortRank({ label: 'Sırada', look: 'queued', isRunning: false })).toBe(2)
  expect(statusSortRank({ label: 'Hata', look: 'failed', isRunning: false })).toBe(3)
  expect(statusSortRank({ label: 'Durduruldu', look: 'stopped', isRunning: false })).toBe(3)
  expect(statusSortRank({ label: 'Diğer', look: 'other', isRunning: false })).toBe(3)
  expect(statusSortRank({ label: 'Cevap hazır', look: 'finished', isRunning: false })).toBe(4)
  expect(statusSortRank(null)).toBe(5)
})

test('sortCardsByStatus groups by status look and keeps existing order within each group', () => {
  const cards = [
    card(1),
    card(2, { session: session(2, 'failed') }),
    card(3, { session: session(3, 'finished') }),
    card(4, { session: session(4, 'running') }),
    card(5, { session: session(5, 'stopped') }),
    card(6, { decisions: [decision(1)] }),
    card(7, { session: session(7, 'finished') }),
    card(8, { session: session(8, 'running'), decisions: [decision(2)] }),
    card(9, { session: session(9, 'finished'), decisions: [decision(3)] }),
    card(10)
  ]

  const orchestrations: Orchestration[] = [
    {
      listId: 1,
      cardId: 99,
      isBusy: false,
      tasks: [
        { cardId: 10, state: 'waiting', agentId: 'claude', waitsFor: [] },
        { cardId: 11, state: 'done', agentId: null, waitsFor: [] }
      ],
      delegations: [{ cardId: 200, listId: 2, fromCardId: 11, state: 'done' }]
    }
  ]

  const withDelegated = [...cards, card(11)]
  const originalIds = withDelegated.map((x) => x.id)

  const sorted = sortCardsByStatus(withDelegated, orchestrations)
  expect(sorted.map((x) => x.id)).toEqual([
    // Running: active sessions (4, 8 — running takes precedence over pending decisions in getStatus).
    4, 8,
    // Waiting: non-running cards with pending decisions (6, 9).
    6, 9,
    // Queued: orchestrator/queued task (10).
    10,
    // Failed and stopped (2, 5), preserving original relative order.
    2, 5,
    // Finished: ready sessions (3, 7) and delegated done task (11).
    3, 7, 11,
    // No status: idle card (1).
    1
  ])
  // Input array is not mutated.
  expect(withDelegated.map((x) => x.id)).toEqual(originalIds)
})

test('mapDropIndex maps displayed drop positions back to stored order', () => {
  const a = card(1)
  const b = card(2)
  const c = card(3, { session: session(3, 'running') })
  const d = card(4)
  const e = card(5, { decisions: [decision(1)] })
  const stored = [a, b, c, d, e]
  const displayed = sortCardsByStatus(stored, [])
  // Displayed order: [c (running), e (waiting), a (idle), b (idle), d (idle)]
  expect(displayed.map((x) => x.id)).toEqual([3, 5, 1, 2, 4])

  // Drop idle card d between a and b (displayedOthers = [c, e, a, b], dropIndex = 3 -> before b at stored index 1).
  expect(mapDropIndex(stored, displayed, d, 3, [])).toBe(1)
  // Drop idle card d above running card c (dropIndex = 0 -> top of idle group, before a at stored index 0).
  expect(mapDropIndex(stored, displayed, d, 0, [])).toBe(0)
  // Drop idle card a at the very end (displayedOthers = [c, e, b, d], dropIndex = 4 -> after d at stored index 3).
  expect(mapDropIndex(stored, displayed, a, 4, [])).toBe(3)
})

test('mapDropIndex keeps higher-priority group reordering accurate when dropped below other groups', () => {
  const a = card(1)
  const e1 = card(2, { decisions: [decision(1)] })
  const b = card(3)
  const e2 = card(4, { decisions: [decision(2)] })
  const stored = [a, e1, b, e2]
  const displayed = sortCardsByStatus(stored, [])
  // Displayed order: [e1, e2, a, b]

  // Drop e1 below idle card a (displayedOthers = [e2, a, b], dropIndex = 2 -> after e2 at stored index 3).
  expect(mapDropIndex(stored, displayed, e1, 2, [])).toBe(3)
  // Drop e2 above e1 (displayedOthers = [e1, a, b], dropIndex = 0 -> before e1 at stored index 1).
  expect(mapDropIndex(stored, displayed, e2, 0, [])).toBe(1)
})

test('mapDropIndex handles cards dragged from another list and empty lists', () => {
  const a = card(1)
  const b = card(2, { session: session(2, 'running') })
  const stored = [a, b]
  const displayed = sortCardsByStatus(stored, [])
  const fromOtherList = card(9, { listId: 2, session: session(9, 'finished') })

  // No finished cards in target list: maps via neighbouring displayed card or end of list.
  expect(mapDropIndex(stored, displayed, fromOtherList, 0, [])).toBe(1)
  expect(mapDropIndex(stored, displayed, fromOtherList, 1, [])).toBe(0)
  expect(mapDropIndex(stored, displayed, fromOtherList, 2, [])).toBe(2)

  // Empty target list.
  expect(mapDropIndex([], [], fromOtherList, 0, [])).toBe(0)
})
