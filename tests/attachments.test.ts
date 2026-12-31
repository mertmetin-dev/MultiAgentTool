import { existsSync, mkdtempSync, realpathSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { AppFolders } from '../src/main/board/appFolders'
import { AttachmentStore, MAX_ATTACHMENT_SIZE, resolveInside, sanitizeDisplayName } from '../src/main/board/attachments'
import { Database } from '../src/main/board/database'
import { boardReducer, emptyBoard } from '../src/renderer/src/boardState'
import type { BoardSnapshot } from '../src/shared/types'

let root: string
let folders: AppFolders

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'multiagenttool-att-')))
  folders = new AppFolders(join(root, 'data'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

test('sanitizeDisplayName strips paths and unsafe characters', () => {
  expect(sanitizeDisplayName('/tmp/../../evil:file*name?.png')).toBe('evil_file_name_.png')
  expect(sanitizeDisplayName('C:\\Users\\a\\..\\report.PDF')).toBe('report.pdf')
  expect(sanitizeDisplayName('...png')).toBe('file.png')
})

test('resolveInside rejects path traversal outside the card folder', () => {
  const folder = folders.getAttachmentFolder(4)
  expect(() => resolveInside(folder, '../other.png')).toThrow()
  expect(() => resolveInside(folder, 'sub/file.png')).toThrow()
  expect(() => resolveInside(folder, '..')).toThrow()
  expect(resolveInside(folder, 'abc-test.png')).toBe(join(folder, 'abc-test.png'))
})

test('AttachmentStore saves allowed files, rejects disallowed types and oversized files', async () => {
  const store = new AttachmentStore(folders, null)
  const png = join(root, 'mockup.png')
  const exe = join(root, 'script.sh')
  const huge = join(root, 'huge.pdf')
  writeFileSync(png, Buffer.from([137, 80, 78, 71]))
  writeFileSync(exe, '#!/bin/sh\n')
  writeFileSync(huge, '')
  truncateSync(huge, MAX_ATTACHMENT_SIZE + 1)

  const saved = await store.save(10, png)
  expect(saved).toMatchObject({ name: 'mockup.png', mimeType: 'image/png', isImage: true, size: 4, textName: null })
  const storedPath = store.getFilePath(10, saved.storedName)
  expect(existsSync(storedPath)).toBe(true)

  await expect(store.save(10, exe)).rejects.toMatchObject({ code: 'attachmentTypeNotAllowed' })
  await expect(store.save(10, huge)).rejects.toMatchObject({ code: 'attachmentTooLarge' })
  await expect(store.save(10, join(root, 'missing.png'))).rejects.toMatchObject({ code: 'attachmentNotFound' })

  store.removeFile(10, saved.storedName, null)
  expect(existsSync(storedPath)).toBe(false)
  expect(existsSync(store.getFolder(10))).toBe(false)
})

test('AttachmentStore converts Word documents to plain text and passes the text path to agents', async () => {
  const converted: string[] = []
  const store = new AttachmentStore(folders, async (source, target) => {
    converted.push(source)
    writeFileSync(target, 'Extracted text from docx')
  })
  const docx = join(root, 'spec.docx')
  writeFileSync(docx, 'fake-docx')

  const saved = await store.save(5, docx)
  expect(saved.textName).toBe(`${saved.storedName}.txt`)
  expect(converted).toHaveLength(1)

  const db = new Database(folders.database)
  try {
    const listId = db.addList('Demo')
    const cardId = db.addCard(listId, { title: 'Task', description: '', folder: null })
    const row = db.addAttachment(cardId, saved)

    const prepared = await store.prepareForAgent(5, [row], () => {})
    expect(prepared).not.toBeNull()
    expect(prepared!.folder).toBe(store.getFolder(5))
    expect(prepared!.text).toContain(store.getFilePath(5, saved.textName!))
    expect(prepared!.text).toContain('converted from .docx to plain text')
  } finally {
    db.close()
  }
})

test('Database migrates from schema version 12 to 13 without losing existing data', () => {
  const file = join(root, 'v12.db')
  const raw = new DatabaseSync(file)
  raw.exec(`
    CREATE TABLE lists (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, position INTEGER NOT NULL, color TEXT, isHidden INTEGER NOT NULL DEFAULT 0) STRICT;
    CREATE TABLE cards (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT NOT NULL, kind TEXT NOT NULL, folder TEXT, listId INTEGER REFERENCES lists (id), position INTEGER NOT NULL, createdAt TEXT NOT NULL, orchestrates INTEGER REFERENCES lists (id), doneAt TEXT, archivedAt TEXT) STRICT;
    CREATE TABLE sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, cardId INTEGER NOT NULL REFERENCES cards (id) ON DELETE CASCADE, agentId TEXT NOT NULL, agentName TEXT NOT NULL, externalId TEXT, folder TEXT, state TEXT NOT NULL, error TEXT, startedAt TEXT NOT NULL, endedAt TEXT, inputTokens INTEGER NOT NULL DEFAULT 0, outputTokens INTEGER NOT NULL DEFAULT 0, effort TEXT) STRICT;
    CREATE TABLE steps (id INTEGER PRIMARY KEY AUTOINCREMENT, sessionId INTEGER NOT NULL REFERENCES sessions (id) ON DELETE CASCADE, key TEXT NOT NULL, parentKey TEXT, kind TEXT NOT NULL, state TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, output TEXT NOT NULL, createdAt TEXT NOT NULL, UNIQUE (sessionId, key)) STRICT;
    CREATE TABLE decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, sessionId INTEGER NOT NULL REFERENCES sessions (id) ON DELETE CASCADE, project TEXT NOT NULL, text TEXT NOT NULL, state TEXT NOT NULL, isReported INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL, connection TEXT, permission TEXT) STRICT;
    INSERT INTO lists (name, position) VALUES ('Existing', 0);
    INSERT INTO cards (title, description, kind, listId, position, createdAt) VALUES ('Keep me', 'Details', 'code', 1, 0, '2026-12-29T00:00:00.000Z');
    PRAGMA user_version = 12;
  `)
  raw.close()

  const db = new Database(file)
  try {
    expect(db.getLists().map((x) => x.name)).toEqual(['Existing'])
    const cards = db.getCards()
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ title: 'Keep me', attachments: [] })

    const added = db.addAttachment(cards[0].id, {
      name: 'doc.pdf', storedName: '12345678-doc.pdf', mimeType: 'application/pdf', size: 120, isImage: false, textName: null
    })
    expect(db.getAttachments(cards[0].id)).toHaveLength(1)
    expect(db.findAttachment(added.id)?.storedName).toBe('12345678-doc.pdf')

    db.removeCard(cards[0].id)
    expect(db.getAttachments(cards[0].id)).toEqual([])
  } finally {
    db.close()
  }
})

test('boardReducer updates attachments without overwriting unsaved edits', () => {
  const snapshot: BoardSnapshot = {
    update: { phase: 'unavailable', failure: null, output: '', source: '' },
    remote: {
      isEnabled: false, allowsBuilds: false, problem: null, networks: [], networkToConfirm: null, trustedNetworks: [], addresses: [],
      pairingEndsAt: null, device: null, isConnected: false
    },
    lists: [{ id: 1, name: 'Demo', color: null, isHidden: false, context: { source: null, projectFolder: null, missingFolder: null, folder: null } }],
    agents: [], projects: [], listNames: [], orchestrations: [],
    settings: {
      appearance: { theme: 'system', accent: 'indigo' },
      permissions: { deleteFiles: false, commit: false, push: false, publishArtifacts: false },
      projectPermissions: {}, savedPermissions: {}, efforts: {}, orchestrator: { maxAgents: 3, agents: {} }, servers: []
    },
    cards: [{
      id: 1, listId: 1, position: 0, title: 'Original', description: '', folder: null,
      orchestrates: null, doneAt: null, archivedAt: null, session: null, decisions: [], attachments: []
    }]
  }

  let state = boardReducer(emptyBoard, { type: 'loaded', snapshot })
  state = boardReducer(state, { type: 'selected', cardId: 1 })
  state = boardReducer(state, { type: 'edited', edits: { title: 'Unsaved draft' } })
  state = boardReducer(state, {
    type: 'event',
    event: {
      type: 'attachments',
      cardId: 1,
      attachments: [{ id: 9, cardId: 1, name: 'shot.png', mimeType: 'image/png', size: 42, isImage: true, createdAt: '2026-12-29T00:00:00.000Z' }]
    }
  })

  expect(state.cards[1].attachments).toHaveLength(1)
  expect(state.selection?.edits.title).toBe('Unsaved draft')
})
