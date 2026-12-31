import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type {
  AgentsAccess, AttachmentView, CardInput, CardView, ConnectionProposal, Decision, Effort, ListColor, PermissionRequest, SessionHistory,
  SessionState, SessionView, StepView
} from '../../shared/types'

const SCHEMA_VERSION = 15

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

// 1 when the list is not shown on the board. Nothing else changes for it.
const UPGRADE_FROM_11 = 'ALTER TABLE lists ADD COLUMN isHidden INTEGER NOT NULL DEFAULT 0;'

const UPGRADE_FROM_12 = `
  CREATE TABLE IF NOT EXISTS attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cardId INTEGER NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    storedName TEXT NOT NULL,
    mimeType TEXT NOT NULL,
    size INTEGER NOT NULL,
    isImage INTEGER NOT NULL DEFAULT 0,
    textName TEXT,
    createdAt TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS attachmentsByCard ON attachments (cardId);
`

// Elevated access mode chosen in the desktop UI for a session in the main folder ('agentsFiles' or 'agentsFull').
// Null for every other session.
const UPGRADE_FROM_13 = 'ALTER TABLE sessions ADD COLUMN access TEXT;'

// 1 when the latest message of the session came from the phone, which limits what its agent may run.
const UPGRADE_FROM_14 = 'ALTER TABLE sessions ADD COLUMN isRemote INTEGER NOT NULL DEFAULT 0;'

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
  ${UPGRADE_FROM_11}
  ${UPGRADE_FROM_12}
  ${UPGRADE_FROM_13}
  ${UPGRADE_FROM_14}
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
  UPGRADE_FROM_10, UPGRADE_FROM_11, UPGRADE_FROM_12, UPGRADE_FROM_13, UPGRADE_FROM_14
]

export interface SessionRow extends Omit<SessionView, 'canContinue'> {
  externalId: string | null
  folder: string | null
  effort: Effort | null
  access: AgentsAccess | null
  // 0 or 1, see setSessionRemote.
  isRemote: number
}

type CardRow = Omit<CardView, 'session' | 'decisions' | 'attachments'>

export interface AttachmentRow extends AttachmentView {
  storedName: string
  // Plain text conversion stored alongside the file (for .doc/.docx/.rtf).
  textName: string | null
}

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
  isHidden: boolean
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
    return this.all<ListRow>('SELECT id, name, color, isHidden FROM lists ORDER BY position')
      .map((x) => ({ ...x, isHidden: Boolean(x.isHidden) }))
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

  setListHidden(id: number, isHidden: boolean): void {
    this.run('UPDATE lists SET isHidden = ? WHERE id = ?', isHidden ? 1 : 0, id)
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

  findSession(id: number): SessionRow | undefined {
    return this.all<SessionRow>('SELECT * FROM sessions WHERE id = ?', id)[0]
  }

  // Its steps and decisions go with it.
  removeSession(id: number): void {
    this.run('DELETE FROM sessions WHERE id = ?', id)
  }

  getHistory(cardId: number): SessionHistory[] {
    return this.getHistoryWithFolders(cardId).map(({ session, steps }) => ({
      session: toSessionView(session),
      steps
    }))
  }

  getHistoryWithFolders(cardId: number): { session: SessionRow; steps: StepView[] }[] {
    return this.all<SessionRow>('SELECT * FROM sessions WHERE cardId = ? ORDER BY id', cardId).map((session) => ({
      session,
      steps: this.all<Omit<StepView, 'cardId'>>(
        `SELECT sessionId, key, parentKey, kind, state, title, body, output
         FROM steps WHERE sessionId = ? ORDER BY id`, session.id).map((x) => ({ ...x, cardId }))
    }))
  }

  addSession(cardId: number, agentId: string, agentName: string, folder: string, access: AgentsAccess | null = null): SessionRow {
    const session: Omit<SessionRow, 'id'> = {
      cardId, agentId, agentName, externalId: null, folder, state: 'running', error: null,
      startedAt: now(), endedAt: null, inputTokens: 0, outputTokens: 0, effort: null, access, isRemote: 0
    }
    const id = this.run(
      'INSERT INTO sessions (cardId, agentId, agentName, folder, state, startedAt, access) VALUES (?, ?, ?, ?, ?, ?, ?)',
      cardId, agentId, agentName, folder, session.state, session.startedAt, access)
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

  setSessionRemote(id: number, isRemote: boolean): void {
    this.run('UPDATE sessions SET isRemote = ? WHERE id = ?', isRemote ? 1 : 0, id)
  }

  // Whether the card is in a list or is the orchestrator of one. Cheap, because it is asked for every event.
  isProjectCard(id: number): boolean {
    return this.all('SELECT 1 FROM cards WHERE id = ? AND (listId IS NOT NULL OR orchestrates IS NOT NULL)', id).length > 0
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
  ): number {
    const state: DecisionRow['state'] = 'waiting'
    return this.run('INSERT INTO decisions (sessionId, project, text, connection, permission, state, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
      sessionId, project, text, connection && JSON.stringify(connection), permission && JSON.stringify(permission), state, now())
  }

  // Stores a permission carried over from an earlier session as already approved and known to the agent.
  addApprovedRequest(sessionId: number, project: string, permission: PermissionRequest): number {
    return this.run(
      'INSERT INTO decisions (sessionId, project, text, connection, permission, state, isReported, createdAt) VALUES (?, ?, ?, ?, ?, ?, 1, ?)',
      sessionId, project, '', null, JSON.stringify(permission), 'approved', now())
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

  getAttachments(cardId: number): AttachmentView[] {
    return this.getAttachmentRows(cardId).map(toAttachmentView)
  }

  getAttachmentRows(cardId: number): AttachmentRow[] {
    return this.all<Omit<AttachmentRow, 'isImage'> & { isImage: number }>(
      'SELECT id, cardId, name, storedName, mimeType, size, isImage, textName, createdAt FROM attachments WHERE cardId = ? ORDER BY id',
      cardId
    ).map((x) => ({ ...x, isImage: Boolean(x.isImage) }))
  }

  findAttachment(id: number): AttachmentRow | undefined {
    const row = this.all<Omit<AttachmentRow, 'isImage'> & { isImage: number }>(
      'SELECT id, cardId, name, storedName, mimeType, size, isImage, textName, createdAt FROM attachments WHERE id = ?',
      id
    )[0]
    return row && { ...row, isImage: Boolean(row.isImage) }
  }

  addAttachment(
    cardId: number,
    attachment: { name: string; storedName: string; mimeType: string; size: number; isImage: boolean; textName: string | null }
  ): AttachmentRow {
    const createdAt = now()
    const id = this.run(
      `INSERT INTO attachments (cardId, name, storedName, mimeType, size, isImage, textName, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      cardId, attachment.name, attachment.storedName, attachment.mimeType, attachment.size,
      attachment.isImage ? 1 : 0, attachment.textName, createdAt
    )
    return { id, cardId, ...attachment, createdAt }
  }

  setAttachmentTextName(id: number, textName: string | null): void {
    this.run('UPDATE attachments SET textName = ? WHERE id = ?', textName, id)
  }

  removeAttachment(id: number): void {
    this.run('DELETE FROM attachments WHERE id = ?', id)
  }

  // Nothing can still be running when the app starts, so close what an earlier crash left open.
  closeInterrupted(): void {
    const stopped: SessionState = 'stopped'
    this.run("UPDATE steps SET state = 'failed' WHERE state = 'running'")
    this.run("UPDATE sessions SET state = ? WHERE state = 'running'", stopped)
  }

  private toCardView(card: CardRow): CardView {
    const session = this.getLatestSession(card.id)
    return {
      ...card,
      session: session ? toSessionView(session) : null,
      decisions: this.getWaitingDecisions(card.id),
      attachments: this.getAttachments(card.id)
    }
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

export function toSessionView(
  { externalId, folder: _, effort: __, access: ___, isRemote: ____, ...session }: SessionRow
): SessionView {
  return { ...session, canContinue: externalId !== null }
}

export function toAttachmentView({ storedName: _, textName: __, ...attachment }: AttachmentRow): AttachmentView {
  return attachment
}

function now(): string {
  return new Date().toISOString()
}
