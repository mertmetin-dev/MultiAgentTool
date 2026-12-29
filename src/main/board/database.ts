import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type {
  CardInput, CardView, ConnectionProposal, Decision, Effort, ListColor, PermissionRequest, SessionHistory, SessionState, SessionView, StepView
} from '../../shared/types'

const SCHEMA_VERSION = 11

const CARD_FIELDS = 'id, title, description, folder, listId, position, orchestrates, doneAt, archivedAt'

// Nothing reads "kind" any more. It stays, so the table does not have to be copied.
const CARD_COLUMNS = `(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    kind TEXT NOT NULL,
    folder TEXT,
    -- Null when the session was started without a card on the board.
    listId INTEGER REFERENCES lists (id),
    position INTEGER NOT NULL,
    createdAt TEXT NOT NULL
  ) STRICT`

const DECISIONS = `
  CREATE TABLE decisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sessionId INTEGER NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    project TEXT NOT NULL,
    text TEXT NOT NULL,
    state TEXT NOT NULL,
    -- 1 when the agent knows what the user answered.
    isReported INTEGER NOT NULL DEFAULT 0,
    createdAt TEXT NOT NULL
  ) STRICT;
  CREATE INDEX decisionsBySession ON decisions (sessionId);
`

// Settings of an MCP server as JSON. Null when the decision is for the notes.
const UPGRADE_FROM_5 = 'ALTER TABLE decisions ADD COLUMN connection TEXT;'

// The list whose orchestrator the card is. Null for every other card.
const UPGRADE_FROM_6 = 'ALTER TABLE cards ADD COLUMN orchestrates INTEGER REFERENCES lists (id);'

const UPGRADE_FROM_7 = `
  ALTER TABLE cards ADD COLUMN doneAt TEXT;
  ALTER TABLE cards ADD COLUMN archivedAt TEXT;
`

// The effort an orchestrator chose for the session. Null when the one of the settings counts.
const UPGRADE_FROM_8 = 'ALTER TABLE sessions ADD COLUMN effort TEXT;'

// What the agent wants to have opened, as JSON. Null for every other decision.
const UPGRADE_FROM_9 = 'ALTER TABLE decisions ADD COLUMN permission TEXT;'

// Optional color name for a list. Null stands for the default look.
const UPGRADE_FROM_10 = 'ALTER TABLE lists ADD COLUMN color TEXT;'

const SCHEMA = `
  CREATE TABLE lists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    position INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE cards ${CARD_COLUMNS};

  CREATE TABLE sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cardId INTEGER NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
    agentId TEXT NOT NULL,
    agentName TEXT NOT NULL,
    -- Conversation id given by the command-line tool, needed to continue it.
    externalId TEXT,
    -- Folder the agent works in. The conversation can only be continued there.
    folder TEXT,
    state TEXT NOT NULL,
    error TEXT,
    startedAt TEXT NOT NULL,
    endedAt TEXT,
    inputTokens INTEGER NOT NULL DEFAULT 0,
    outputTokens INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX sessionsByCard ON sessions (cardId);

  CREATE TABLE steps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sessionId INTEGER NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    parentKey TEXT,
    kind TEXT NOT NULL,
    state TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    output TEXT NOT NULL,
    createdAt TEXT NOT NULL,
    UNIQUE (sessionId, key)
  ) STRICT;
  ${DECISIONS}
  ${UPGRADE_FROM_5}
  ${UPGRADE_FROM_6}
  ${UPGRADE_FROM_7}
  ${UPGRADE_FROM_8}
  ${UPGRADE_FROM_9}
  ${UPGRADE_FROM_10}
`

// Version 1 required a list for every card. SQLite can only change that by copying the table.
// The sequence is kept, because a new card must not get the folder of a deleted one.
const UPGRADE_FROM_1 = `
  CREATE TABLE newCards ${CARD_COLUMNS};
  INSERT INTO newCards SELECT id, title, description, kind, folder, listId, position, createdAt FROM cards;
  DELETE FROM sqlite_sequence WHERE name = 'newCards';
  UPDATE sqlite_sequence SET name = 'newCards' WHERE name = 'cards';
  DROP TABLE cards;
  ALTER TABLE newCards RENAME TO cards;
`

const UPGRADE_FROM_2 = 'ALTER TABLE lists ADD COLUMN memoryFile TEXT;'

// Lists are projects now, so the first lists of earlier versions go when nothing is in them.
const UPGRADE_FROM_3 = `
  ALTER TABLE lists DROP COLUMN memoryFile;
  ALTER TABLE sessions ADD COLUMN folder TEXT;
  DELETE FROM lists WHERE name IN ('Yapılacaklar', 'Yapılıyor', 'Bitti')
    AND id NOT IN (SELECT listId FROM cards WHERE listId IS NOT NULL);
`

// The step at index 0 upgrades version 1, and so on.
const UPGRADES = [
  UPGRADE_FROM_1, UPGRADE_FROM_2, UPGRADE_FROM_3, DECISIONS, UPGRADE_FROM_5, UPGRADE_FROM_6, UPGRADE_FROM_7, UPGRADE_FROM_8, UPGRADE_FROM_9,
  UPGRADE_FROM_10
]

export interface SessionRow extends Omit<SessionView, 'canContinue'> {
  externalId: string | null
  folder: string | null
  effort: Effort | null
}

type CardRow = Omit<CardView, 'session' | 'decisions'>

export interface DecisionRow extends Decision {
  sessionId: number
  state: 'waiting' | 'approved' | 'rejected'
}

// The connection and the permission are still text.
type Stored<T extends Decision> = Omit<T, 'connection' | 'permission'> & { connection: string | null; permission: string | null }

export interface ListRow {
  id: number
  name: string
  color: ListColor | null
}

export class Database {
  private readonly db: DatabaseSync

  constructor(file: string) {
    this.db = new DatabaseSync(file)
    const { user_version: version } = this.db.prepare('PRAGMA user_version').get() as { user_version: number }
    if (version === 0) {
      this.transaction(() => this.db.exec(`${SCHEMA} PRAGMA user_version = ${SCHEMA_VERSION};`))
    } else if (version < SCHEMA_VERSION) {
      // Otherwise dropping the old table would delete all sessions with it.
      this.db.exec('PRAGMA foreign_keys = OFF')
      this.transaction(() => this.db.exec(`${UPGRADES.slice(version - 1).join('\n')} PRAGMA user_version = ${SCHEMA_VERSION};`))
      this.db.exec('PRAGMA foreign_keys = ON')
    } else if (version !== SCHEMA_VERSION) {
      throw new Error(`The board was saved by another version of the app (${version})`)
    }
  }

  close(): void {
    this.db.close()
  }

  transaction(action: () => void): void {
    this.db.exec('BEGIN')
    try {
      action()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  getLists(): ListRow[] {
    return this.all<ListRow>('SELECT id, name, color FROM lists ORDER BY position')
  }

  addList(name: string): number {
    return this.run('INSERT INTO lists (name, position) VALUES (?, (SELECT coalesce(max(position), -1) + 1 FROM lists))', name)
  }

  renameList(id: number, name: string): void {
    this.run('UPDATE lists SET name = ? WHERE id = ?', name, id)
  }

  setListColor(id: number, color: ListColor | null): void {
    this.run('UPDATE lists SET color = ? WHERE id = ?', color, id)
  }

  removeList(id: number): void {
    // The sessions of the orchestrator stay.
    this.run('UPDATE cards SET orchestrates = NULL WHERE orchestrates = ?', id)
    this.run('DELETE FROM lists WHERE id = ?', id)
  }

  placeList(id: number, index: number): void {
    this.transaction(() => {
      const ids = this.getLists().map((x) => x.id).filter((x) => x !== id)
      ids.splice(Math.max(0, index), 0, id)
      ids.forEach((listId, position) => this.run('UPDATE lists SET position = ? WHERE id = ?', position, listId))
    })
  }

  getCards(): CardView[] {
    return this.all<CardRow>(
      `SELECT ${CARD_FIELDS} FROM cards ORDER BY position`
    ).map((x) => this.toCardView(x))
  }

  findCard(id: number): CardView | undefined {
    const card = this.all<CardRow>(
      `SELECT ${CARD_FIELDS} FROM cards WHERE id = ?`, id
    )[0]
    return card && this.toCardView(card)
  }

  addCard(listId: number | null, input: CardInput, orchestrates: number | null = null): number {
    return this.run(
      `INSERT INTO cards (title, description, kind, folder, listId, orchestrates, position, createdAt)
       VALUES (?, ?, 'code', ?, ?, ?, (SELECT coalesce(max(position), -1) + 1 FROM cards WHERE listId = ? AND archivedAt IS NULL), ?)`,
      input.title, input.description, input.folder, listId, orchestrates, listId, now()
    )
  }

  findOrchestrator(listId: number): number | undefined {
    return this.all<{ id: number }>('SELECT id FROM cards WHERE orchestrates = ?', listId)[0]?.id
  }

  updateCard(id: number, input: CardInput): void {
    this.run('UPDATE cards SET title = ?, description = ?, folder = ? WHERE id = ?', input.title, input.description, input.folder, id)
  }

  removeCard(id: number): void {
    this.run('DELETE FROM cards WHERE id = ?', id)
  }

  setDone(id: number, isDone: boolean): void {
    this.run('UPDATE cards SET doneAt = ? WHERE id = ?', isDone ? now() : null, id)
  }

  // Archived cards have no place in the list. One that comes back goes to the end.
  setArchived(id: number, listId: number, isArchived: boolean): void {
    this.transaction(() => {
      this.run('UPDATE cards SET archivedAt = ? WHERE id = ?', isArchived ? now() : null, id)
      const ids = this.getCardIds(listId, id)
      this.numberCards(listId, isArchived ? ids : [...ids, id])
    })
  }

  // Puts the card at the given place and numbers the list again.
  placeCard(id: number, listId: number, index: number): void {
    this.transaction(() => {
      const ids = this.getCardIds(listId, id)
      ids.splice(Math.max(0, index), 0, id)
      this.numberCards(listId, ids)
    })
  }

  private getCardIds(listId: number, except: number): number[] {
    return this.all<{ id: number }>(
      'SELECT id FROM cards WHERE listId = ? AND id <> ? AND archivedAt IS NULL ORDER BY position', listId, except).map((x) => x.id)
  }

  private numberCards(listId: number, ids: number[]): void {
    ids.forEach((id, position) => this.run('UPDATE cards SET listId = ?, position = ? WHERE id = ?', listId, position, id))
  }

  getLatestSession(cardId: number): SessionRow | undefined {
    return this.all<SessionRow>('SELECT * FROM sessions WHERE cardId = ? ORDER BY id DESC LIMIT 1', cardId)[0]
  }

  getHistory(cardId: number): SessionHistory[] {
    return this.all<SessionRow>('SELECT * FROM sessions WHERE cardId = ? ORDER BY id', cardId).map((session) => ({
      session: toSessionView(session),
      steps: this.all<Omit<StepView, 'cardId'>>(
        `SELECT sessionId, key, parentKey, kind, state, title, body, output
         FROM steps WHERE sessionId = ? ORDER BY id`, session.id).map((x) => ({ ...x, cardId }))
    }))
  }

  addSession(cardId: number, agentId: string, agentName: string, folder: string): SessionRow {
    const session: Omit<SessionRow, 'id'> = {
      cardId, agentId, agentName, externalId: null, folder, state: 'running', error: null,
      startedAt: now(), endedAt: null, inputTokens: 0, outputTokens: 0, effort: null
    }
    const id = this.run(
      'INSERT INTO sessions (cardId, agentId, agentName, folder, state, startedAt) VALUES (?, ?, ?, ?, ?, ?)',
      cardId, agentId, agentName, folder, session.state, session.startedAt)
    return { ...session, id }
  }

  saveSession(session: SessionRow): void {
    this.run(
      `UPDATE sessions SET externalId = ?, state = ?, error = ?, endedAt = ?, inputTokens = ?, outputTokens = ?
       WHERE id = ?`,
      session.externalId, session.state, session.error, session.endedAt, session.inputTokens, session.outputTokens, session.id)
  }

  setSessionEffort(id: number, effort: Effort): void {
    this.run('UPDATE sessions SET effort = ? WHERE id = ?', effort, id)
  }

  saveStep(step: StepView): void {
    this.run(
      `INSERT INTO steps (sessionId, key, parentKey, kind, state, title, body, output, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (sessionId, key) DO UPDATE SET parentKey = excluded.parentKey, kind = excluded.kind,
         state = excluded.state, title = excluded.title, body = excluded.body, output = excluded.output`,
      step.sessionId, step.key, step.parentKey, step.kind, step.state, step.title, step.body, step.output, now())
  }

  addDecision(
    sessionId: number, project: string, text: string, connection: ConnectionProposal | null, permission: PermissionRequest | null = null
  ): void {
    const state: DecisionRow['state'] = 'waiting'
    this.run('INSERT INTO decisions (sessionId, project, text, connection, permission, state, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
      sessionId, project, text, connection && JSON.stringify(connection), permission && JSON.stringify(permission), state, now())
  }

  // Everything the agent of the session asked to have opened, in any state.
  getRequests(sessionId: number): (DecisionRow & { permission: PermissionRequest })[] {
    return this.getDecisions(
      `SELECT id, sessionId, project, text, connection, permission, state FROM decisions
       WHERE sessionId = ? AND permission IS NOT NULL ORDER BY id`, sessionId)
  }

  // Nobody waits for the requests of earlier sessions of the card any more.
  closeOldRequests(cardId: number, sessionId: number): void {
    this.run(
      `UPDATE decisions SET state = 'rejected' WHERE state = 'waiting' AND permission IS NOT NULL AND sessionId <> ?
       AND sessionId IN (SELECT id FROM sessions WHERE cardId = ?)`, sessionId, cardId)
  }

  findDecision(id: number): (DecisionRow & { cardId: number; agentName: string }) | undefined {
    return this.getDecisions<DecisionRow & { cardId: number; agentName: string }>(
      `SELECT decisions.id, sessionId, project, text, connection, permission, decisions.state, cardId, agentName
       FROM decisions JOIN sessions ON sessions.id = sessionId WHERE decisions.id = ?`, id)[0]
  }

  setDecisionState(id: number, state: DecisionRow['state']): void {
    this.run('UPDATE decisions SET state = ? WHERE id = ?', state, id)
  }

  getWaitingDecisions(cardId: number): Decision[] {
    return this.getDecisions<Decision>(
      `SELECT decisions.id, project, text, connection, permission FROM decisions JOIN sessions ON sessions.id = sessionId
       WHERE cardId = ? AND decisions.state = 'waiting' ORDER BY decisions.id`, cardId)
  }

  // Answers of the user that the agent of the session does not know yet.
  getUnreportedDecisions(sessionId: number): DecisionRow[] {
    return this.getDecisions<DecisionRow>(
      `SELECT id, sessionId, project, text, connection, permission, state FROM decisions
       WHERE sessionId = ? AND state <> 'waiting' AND isReported = 0 ORDER BY id`, sessionId)
  }

  markReported(decisions: DecisionRow[]): void {
    decisions.forEach((x) => this.run('UPDATE decisions SET isReported = 1 WHERE id = ?', x.id))
  }

  // Nothing can still be running when the app starts, so close what an earlier crash left open.
  closeInterrupted(): void {
    const stopped: SessionState = 'stopped'
    this.run("UPDATE steps SET state = 'failed' WHERE state = 'running'")
    this.run("UPDATE sessions SET state = ? WHERE state = 'running'", stopped)
  }

  private toCardView(card: CardRow): CardView {
    const session = this.getLatestSession(card.id)
    return { ...card, session: session ? toSessionView(session) : null, decisions: this.getWaitingDecisions(card.id) }
  }

  private getDecisions<T extends Decision>(sql: string, id: number): T[] {
    return this.all<Stored<T>>(sql, id).map((x) => ({
      ...x, connection: x.connection && JSON.parse(x.connection), permission: x.permission && JSON.parse(x.permission)
    }) as T)
  }

  private all<T>(sql: string, ...values: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...values).map((x) => ({ ...x }) as T)
  }

  private run(sql: string, ...values: SQLInputValue[]): number {
    return Number(this.db.prepare(sql).run(...values).lastInsertRowid)
  }
}

export function toSessionView({ externalId, folder: _, effort: __, ...session }: SessionRow): SessionView {
  return { ...session, canContinue: externalId !== null }
}

function now(): string {
  return new Date().toISOString()
}
