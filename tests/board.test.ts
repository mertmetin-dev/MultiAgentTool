import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { antigravityProvider } from '../src/main/agents/antigravity'
import { claudeProvider } from '../src/main/agents/claude'
import type { AgentOptions } from '../src/main/agents/options'
import { AgentRunner } from '../src/main/board/agentRunner'
import { AppFolders } from '../src/main/board/appFolders'
import { BoardService } from '../src/main/board/boardService'
import { BoardTools, type ToolAccess } from '../src/main/board/boardTools'
import { Connections } from '../src/main/board/connections'
import { Database } from '../src/main/board/database'
import { PermissionStore } from '../src/main/board/permissions'
import { ProjectContexts } from '../src/main/board/projectContexts'
import { boardReducer, emptyBoard } from '../src/renderer/src/boardState'
import type { BoardErrorCode, BoardEvent, CardView, McpServer, SessionView } from '../src/shared/types'

// Runs the board with small shell scripts in place of the real command-line tools.
const ANSWER = `echo '{"type":"system","subtype":"init","session_id":"conversation-1"}'
printf '{"type":"assistant","uuid":"%s","message":{"content":[{"type":"text","text":"done"}]}}\\n' "$$"`

const UNITY: McpServer = { command: 'uvx', args: ['unity server'], allowedTools: ['get_scene', 'save'] }

let root: string
let db: Database
let runner: AgentRunner
let board: BoardService
let tools: BoardTools
let connections: Connections
let events: BoardEvent[]

beforeEach(async () => {
  events = []
  root = realpathSync(mkdtempSync(join(tmpdir(), 'multiagenttool-')))

  // The quick agent saves its prompt and arguments next to the scripts.
  const quick = writeScript('quick', `cat > '${root}/prompt.txt'\necho "$@" > '${root}/arguments.txt'\n${ANSWER}`)
  // The slow agent starts a command of its own and saves its process id.
  const slow = writeScript('slow', `${ANSWER}\nsleep 60 &\necho $! > '${root}/child.txt'\nwait`)
  const broken = writeScript('broken', "echo 'not signed in' >&2\nexit 3")
  const where = writeScript('where', `pwd > '${root}/folder.txt'\necho "$@" > '${root}/arguments.txt'\n${ANSWER}`)
  // The metered agents answer a separate call for the quota, which has to close its input.
  const usage = '{"command":{"data":{"groups":[{"buckets":[{"id":"gemini-5h","remaining_fraction":0.75}]}]}}}'
  const metered = writeScript('metered', `if [ "$2" = /usage ]; then\ncat > /dev/null\necho '${usage}'\nelse\n${ANSWER}\nfi`)
  const unmetered = writeScript('unmetered', `if [ "$2" = /usage ]; then\necho x >> '${root}/calls.txt'\nexit 1\nfi\n${ANSWER}`)
  const commands = { quick, other: quick, where, slow, slow2: slow, slow3: slow, broken, metered, unmetered, missing: 'no-such-command-here' }
  const names = Object.keys(commands)
  const getProvider = (name: string) => name.endsWith('metered') ? { ...claudeProvider, quota: antigravityProvider.quota } : claudeProvider

  const rule = (name: string) => ({
    open: { allow: [`open-${name}`], deny: [], note: '' }, blocked: { allow: [], deny: [`no-${name}`], note: '' }
  })
  const codePermissions = { deleteFiles: rule('delete'), commit: rule('commit'), push: rule('push') }
  const options: AgentOptions = {
    maxParallel: 2,
    mainFolder: join(root, 'main'),
    projectsFolder: 'Projects',
    codeFolders: [join(root, 'projects')],
    contextFiles: ['CLAUDE.md', 'MEMORY.md'],
    list: names.map((x) => ({ id: x, name: x, provider: x, model: 'test' })),
    providers: Object.fromEntries(Object.entries(commands).map(([name, command]) =>
      [name, { name, color: '#000000', folder: name === 'quick' ? 'Claude' : 'Gemini', command, generalArgs: ['--general'], codeArgs: ['--code'], codeNote: 'Rules.', codePermissions }]))
  }

  const folders = new AppFolders(join(root, 'data'))
  db = new Database(folders.database)
  connections = new Connections(folders.connections, folders.knownTools)
  tools = new BoardTools({
    getLists: () => board.getLists(),
    create: (listId, input) => board.create(listId, input),
    proposeDecision: (cardId, listId, text) => board.proposeDecision(cardId, listId, text),
    getServers: () => connections.getServers(),
    proposeConnection: (...proposal) => board.proposeConnection(...proposal)
  })
  await tools.open()
  runner = new AgentRunner(db, options, Object.fromEntries(names.map((x) => [x, getProvider(x)])), folders, tools, connections, (x) => events.push(x))
  board = new BoardService(db, runner, options, new ProjectContexts(options), connections, new PermissionStore(folders.permissions), (x) => events.push(x))
  board.addList('Demo')
  board.addList('Second')
})

afterEach(async () => {
  await runner.stopAll()
  tools.close()
  db.close()
  rmSync(root, { recursive: true })
})

test('creating a card starts nothing', () => {
  expect(create('Task')).toMatchObject({ listId: todo(), session: null })
  expect(runner.runningCount).toBe(0)
})

test('starting an agent sends the task and stores the answer', async () => {
  const card = board.create(todo(), { title: 'Title', description: 'Details', kind: 'general', folder: null })

  await board.start(card.id, 'quick')
  const session = await waitForEnd(card.id)

  expect(session.state).toBe('finished')
  expect(read('prompt.txt')).toBe('Task: Title\n\nDetails')
  expect(read('arguments.txt')).toContain('--general')
  const history = board.getSessions(card.id)
  expect(history).toHaveLength(1)
  expect(history[0].steps.map((x) => x.kind)).toEqual(['user', 'text'])
})

test('a note for the agent follows the text of the card and does not change the card', async () => {
  const card = board.create(todo(), { title: 'Title', description: 'Details', kind: 'general', folder: null })
  await board.start(card.id, 'quick', ' Only the login page\n')
  await waitForEnd(card.id)

  expect(read('prompt.txt')).toBe('Task: Title\n\nDetails\n\nOnly the login page')
  expect(board.getSessions(card.id)[0].steps[0]).toMatchObject({ kind: 'user', body: 'Task: Title\n\nDetails\n\nOnly the login page' })
  expect(find(card.id)).toMatchObject({ title: 'Title', description: 'Details' })

  const short = create('Short')
  await board.start(short.id, 'quick', ' ')
  await waitForEnd(short.id)
  expect(read('prompt.txt')).toBe('Task: Short')
})

test('a session can start without a card on the board', async () => {
  const id = await board.startNew({ agentId: 'quick', prompt: ' First line\nmore ', kind: 'general', folder: null })
  await waitForEnd(id)

  expect(read('prompt.txt')).toBe('First line\nmore')
  expect(find(id)).toMatchObject({ title: 'First line', listId: null, session: { state: 'finished' } })
})

test('a session that cannot start leaves nothing behind', async () => {
  await refused('commandNotFound', () =>
    board.startNew({ agentId: 'missing', prompt: 'Task', kind: 'general', folder: null }))
  await refused('invalidCard', () => board.startNew({ agentId: 'quick', prompt: ' ', kind: 'general', folder: null }))

  expect(board.getCards()).toEqual([])
})

test('a board of version 1 keeps its cards and sessions', () => {
  const file = join(root, 'old.db')
  const old = new DatabaseSync(file)
  old.exec(`
    CREATE TABLE lists (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, position INTEGER NOT NULL) STRICT;
    CREATE TABLE cards (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT NOT NULL,
      kind TEXT NOT NULL, folder TEXT, listId INTEGER NOT NULL REFERENCES lists (id), position INTEGER NOT NULL,
      createdAt TEXT NOT NULL) STRICT;
    CREATE TABLE sessions (id INTEGER PRIMARY KEY AUTOINCREMENT,
      cardId INTEGER NOT NULL REFERENCES cards (id) ON DELETE CASCADE, agentId TEXT NOT NULL, agentName TEXT NOT NULL,
      externalId TEXT, state TEXT NOT NULL, error TEXT, startedAt TEXT NOT NULL, endedAt TEXT,
      inputTokens INTEGER NOT NULL DEFAULT 0, outputTokens INTEGER NOT NULL DEFAULT 0) STRICT;
    INSERT INTO lists VALUES (1, 'Yapılacaklar', 0), (2, 'Yapılıyor', 1), (3, 'Universal', 2);
    INSERT INTO cards VALUES (1, 'Kept', '', 'general', NULL, 1, 0, ''), (7, 'Deleted', '', 'general', NULL, 1, 1, '');
    INSERT INTO sessions (cardId, agentId, agentName, state, startedAt) VALUES (1, 'quick', 'quick', 'finished', '');
    DELETE FROM cards WHERE id = 7;
    PRAGMA user_version = 1;`)
  old.close()

  const upgraded = new Database(file)
  expect(upgraded.getCards()).toMatchObject([{ id: 1, title: 'Kept', session: { state: 'finished' } }])
  // The first lists of that version go, unless there are cards in them.
  expect(upgraded.getLists().map((x) => x.name)).toEqual(['Yapılacaklar', 'Universal'])
  // The number of a deleted card is not used again.
  expect(upgraded.addCard(null, { title: 'New', description: '', kind: 'general', folder: null })).toBe(8)
  upgraded.removeCard(1)
  expect(upgraded.getHistory(1)).toEqual([])
  upgraded.close()
})

test('an agent can add a card, but only while it runs', async () => {
  const access = tools.grant({ cardId: 1, listId: todo() })
  const add = (input: object) => callTool(access, 'tools/call', { name: 'add_card', arguments: input })

  expect(await callTool(access, 'tools/list', {})).toMatchObject({ result: { tools: [{ name: 'add_card' }, { name: 'propose_decision' }, { name: 'propose_connection' }] } })
  expect(await add({ title: 'Milk', description: 'Two bottles' })).toMatchObject({ result: { content: [{ type: 'text' }] } })
  expect(await add({ title: 'Other', list: 'No such list' })).toMatchObject({ result: { isError: true } })
  expect(await add({ title: ' ' })).toMatchObject({ result: { isError: true } })
  expect(await callTool(access, 'tools/call', { name: 'delete_card' })).toHaveProperty('error')

  expect(board.getCards()).toMatchObject([{ title: 'Milk', description: 'Two bottles', listId: todo(), session: null }])
  expect(runner.runningCount).toBe(0)

  tools.revoke(access)
  expect(await add({ title: 'Late' })).toBe(401)
  expect(await callTool({ ...access, token: '' }, 'tools/list', {})).toBe(401)
})

test('an agent gets the notes of the project the list is named after', async () => {
  writeNotes('Projects/demo/MEMORY.md', 'Old notes')
  writeNotes('Projects/demo/CLAUDE.md', 'Rules')
  writeNotes('Claude/MEMORY.md', 'Own notes')
  writeNotes('Gemini/MEMORY.md', 'Notes of the other one')
  const card = create('Task')
  expect(board.getLists()[0].context).toEqual({ source: 'Projects/demo', projectFolder: null })

  writeNotes('Projects/demo/MEMORY.md', 'New notes')
  await board.start(card.id, 'quick')
  await waitForEnd(card.id)

  expect(read('prompt.txt')).toMatch(/<own_notes>[^]*Own notes[^]*<\/own_notes>[^]*<project_notes>[^]*Rules[^]*New notes[^]*<\/project_notes>[^]*\n\nTask: Task$/)
  expect(read('prompt.txt')).not.toContain('other one')
  expect(board.getSessions(card.id)[0].steps[0]).toMatchObject({ kind: 'user', title: 'Claude · Projects/demo', body: 'Task: Task' })

  await board.reply(card.id, 'And now?')
  await waitForEnd(card.id)
  expect(read('prompt.txt')).toBe('And now?')
})

test('a proposed decision reaches the notes only when the user approves it', async () => {
  const notes = '# Demo\n\nOld line\n\n## Log\n- first\n'
  const file = 'main/Projects/Demo/MEMORY.md'
  writeNotes('Projects/Demo/MEMORY.md', notes)
  const card = create('Task')
  await board.start(card.id, 'quick')
  await waitForEnd(card.id)
  const access = tools.grant({ cardId: card.id, listId: todo() })
  const propose = (decision: string) => callTool(access, 'tools/call', { name: 'propose_decision', arguments: { decision } })

  expect(await propose('Save as JSON,\n## because it is simple')).not.toHaveProperty('result.isError')
  await propose('Save as JSON, ## because it is simple')
  await propose('Use XML')
  await propose('Use tabs')
  expect(await propose('  ')).toMatchObject({ result: { isError: true } })
  expect(read(file)).toBe(notes)
  expect(find(card.id).decisions.map((x) => x.text)).toEqual(['Save as JSON, ## because it is simple', 'Use XML', 'Use tabs'])

  const [json, xml, tabs] = find(card.id).decisions
  board.decide(json.id, true)
  board.decide(json.id, true)
  board.decide(xml.id, false)
  board.decide(xml.id, true)
  board.decide(tabs.id, true)
  const date = new Date().toLocaleDateString('sv-SE')
  expect(read(file)).toBe(`${notes}\n## Uygulamada onaylanan kararlar\n\n` +
    `- ${date} (quick): Use tabs\n- ${date} (quick): Save as JSON, ## because it is simple\n`)
  expect(find(card.id).decisions).toEqual([])
  expect(runner.runningCount).toBe(0)

  // The agent hears about the answers once, with the next message.
  await board.reply(card.id, 'Go on')
  await waitForEnd(card.id)
  expect(read('prompt.txt')).toMatch(/- approved: Save as JSON[^]*- rejected: Use XML[^]*\n\nGo on$/)
  expect(board.getSessions(card.id)[0].steps.findLast((x) => x.kind === 'user')).toMatchObject({ title: '', body: 'Go on' })
  await board.reply(card.id, 'More')
  await waitForEnd(card.id)
  expect(read('prompt.txt')).toBe('More')
})

test('a decision needs a project, and waits when the notes are gone', async () => {
  const card = create('Task')
  await board.start(card.id, 'quick')
  await waitForEnd(card.id)
  expect(board.proposeDecision(card.id, todo(), 'Lost')).toBe(false)
  expect(board.proposeDecision(card.id, null, 'Lost')).toBe(false)

  // Rules alone are enough. The file for the memory is made with the first decision.
  writeNotes('Projects/Demo/CLAUDE.md', 'Rules')
  expect(board.proposeDecision(card.id, todo(), 'Keep')).toBe(true)
  const [decision] = find(card.id).decisions
  rmSync(join(root, 'main/Projects/Demo'), { recursive: true })
  await refused('noProject', () => board.decide(decision.id, true))
  expect(find(card.id).decisions).toHaveLength(1)

  writeNotes('Projects/Demo/CLAUDE.md', 'Rules')
  board.decide(decision.id, true)
  expect(read('main/Projects/Demo/MEMORY.md')).toContain('(quick): Keep')
  expect(read('main/Projects/Demo/CLAUDE.md')).toBe('Rules')
  expect(existsSync(join(root, 'main/Projects/Demo/MEMORY.md.new'))).toBe(false)
})

test('only code cards of a project get its MCP servers', async () => {
  writeConnections({ mcpServers: { Unity: UNITY, Other: UNITY }, projects: { demo: { mcpServers: ['Unity'] } } })
  const project = join(root, 'project')
  mkdirSync(project)
  const code = board.create(todo(), { title: 'Code', description: '', kind: 'code', folder: project })
  await board.start(code.id, 'quick')
  await waitForEnd(code.id)
  expect(read('arguments.txt')).toContain('"Unity":{"type":"stdio","command":"uvx","args":["unity server"]}')
  expect(read('arguments.txt')).toContain('--allowedTools mcp__Unity__get_scene,mcp__Unity__save')
  expect(read('arguments.txt')).not.toContain('Other')
  expect(read('arguments.txt')).not.toContain('"allowedTools"')
  expect(read('prompt.txt')).toBe('Task: Code\n\nRules. Of the MCP server Unity, only these tools are open: get_scene, save.')

  // A reply reads the settings again.
  writeConnections({ mcpServers: { Unity: UNITY }, projects: {} })
  await board.reply(code.id, 'And now?')
  await waitForEnd(code.id)
  expect(read('arguments.txt')).not.toContain('Unity')

  writeConnections({ mcpServers: { Unity: UNITY }, projects: { Demo: { mcpServers: ['Unity'] } } })
  const general = create('Task')
  await board.start(general.id, 'quick')
  await waitForEnd(general.id)
  expect(read('arguments.txt')).not.toContain('Unity')
})

test('everything is blocked until the user opens it', async () => {
  const project = join(root, 'project')
  mkdirSync(project)
  const card = board.create(todo(), { title: 'Code', description: '', kind: 'code', folder: project })
  const run = async () => {
    await board.start(card.id, 'quick')
    await waitForEnd(card.id)
    return read('arguments.txt').match(/\b(open|no)-\w+/g)
  }
  expect(await run()).toEqual(['no-delete', 'no-commit', 'no-push'])

  board.setPermission('commit', true)
  expect(board.getSettings().permissions).toEqual({ deleteFiles: false, commit: true, push: false })
  expect(await run()).toEqual(['no-delete', 'open-commit', 'no-push'])
  board.setPermission('commit', false)
  expect(await run()).toEqual(['no-delete', 'no-commit', 'no-push'])

  for (const text of ['{', '[]', 'null', '{"push":"yes","commit":1}']) {
    writeFileSync(join(root, 'data/permissions.json'), text)
    expect(await run()).toEqual(['no-delete', 'no-commit', 'no-push'])
  }

  const general = create('Task')
  await board.start(general.id, 'quick')
  await waitForEnd(general.id)
  expect(read('arguments.txt')).not.toMatch(/\b(open|no)-/)
})

test('the tools of a server can be opened and closed', () => {
  expect(board.getSettings().servers).toEqual([])
  writeConnections({ mcpServers: { Unity: UNITY }, projects: { Demo: { mcpServers: ['Unity'] } } })
  connections.rememberTools('Unity', ['save', 'play', 'get_scene', 'bad,Bash(*)'])
  board.setTool('Unity', 'play', true)
  expect(board.getSettings().servers).toEqual([{
    name: 'Unity', projects: ['Demo'], isComplete: true,
    tools: [{ name: 'get_scene', isOpen: true }, { name: 'play', isOpen: true }, { name: 'save', isOpen: true }]
  }])

  board.setTool('Unity', 'x,Bash(*)', true)
  board.setTool('None', 'play', true)
  for (const tool of ['get_scene', 'save', 'play']) {
    board.setTool('Unity', tool, false)
  }
  expect(connections.read('Demo')).toEqual({ Unity: { ...UNITY, allowedTools: [] } })

  writeFileSync(join(root, 'data/mcp.json'), '{')
  expect(board.getSettings().servers).toBeNull()
})

test('settings that are not valid start nothing', async () => {
  const project = join(root, 'project')
  mkdirSync(project)
  const card = board.create(todo(), { title: 'Code', description: '', kind: 'code', folder: project })
  const servers: Record<string, unknown>[] = [
    {}, { Unity: { command: 'uvx' } }, { Unity: { ...UNITY, allowedTools: ['save,Bash(*)'] } }, { Unity: { ...UNITY, url: 'http://a' } }
  ]
  for (const mcpServers of servers) {
    writeConnections({ mcpServers, projects: { Demo: { mcpServers: ['Unity'] } } })
    await refused('invalidConnections', () => board.start(card.id, 'quick'))
  }

  writeFileSync(join(root, 'data/mcp.json'), '{')
  await refused('invalidConnections', () => board.start(card.id, 'quick'))
  expect(runner.runningCount).toBe(0)

  // Agents without servers keep working.
  const access = tools.grant({ cardId: card.id, listId: todo() })
  expect(await callTool(access, 'tools/list', {})).toHaveProperty('result.tools.length', 3)
})

test('a proposed connection is saved only when the user approves it', async () => {
  writeConnections({ mcpServers: { Unity: UNITY }, projects: { Second: { mcpServers: ['Unity'] } } })
  const before = read('data/mcp.json')
  const card = create('Task')
  await board.start(card.id, 'quick')
  await waitForEnd(card.id)
  const access = tools.grant({ cardId: card.id, listId: todo() })
  const propose = (input: object) => callTool(access, 'tools/call', { name: 'propose_connection', arguments: { reason: 'Scenes', ...input } })

  for (const input of [
    { name: 'New' }, { name: 'New', command: 'npx' }, { name: 'New', command: 'npx', allowed_tools: ['*'] },
    { name: 'a b', command: 'npx', allowed_tools: ['a'] }, { name: 'multiagenttool', command: 'npx', allowed_tools: ['a'] },
    { name: 'New', command: 'npx', url: 'http://a', allowed_tools: ['a'] }, { name: 'New', url: 'file:///a', allowed_tools: ['a'] },
    { name: 'New', command: 'npx', env_variables: ['KEY=secret'], allowed_tools: ['a'] }, { name: 'Unity', reason: ' ' }
  ]) {
    expect(await propose(input)).toMatchObject({ result: { isError: true } })
  }

  const web = { name: 'Web', url: 'https://example.com/mcp', token_variable: 'WEB_TOKEN', allowed_tools: ['find'] }
  for (const input of [{ name: 'Unity' }, { name: 'Unity' }, web, { name: 'Unity', command: 'npx', allowed_tools: ['a'] }]) {
    expect(await propose(input)).not.toHaveProperty('result.isError')
  }

  expect(read('data/mcp.json')).toBe(before)
  const [unity, other, changed] = find(card.id).decisions
  expect([unity, other, changed].map((x) => x.connection)).toEqual([
    { name: 'Unity', server: UNITY, affects: [] },
    { name: 'Web', server: { url: web.url, headers: { Authorization: 'Bearer ${WEB_TOKEN}' }, allowedTools: ['find'] }, affects: [] },
    { name: 'Unity', server: { command: 'npx', args: [], allowedTools: ['a'] }, affects: ['Second'] }
  ])

  board.decide(unity.id, true)
  events = []
  board.decide(other.id, true)
  // A new server is in the settings right away, with the tools the user approved.
  expect(events.find((x) => x.type === 'settings')).toMatchObject({ settings: { servers: [
    { name: 'Unity' }, { name: 'Web', projects: ['Demo'], isComplete: false, tools: [{ name: 'find', isOpen: true }] }
  ] } })
  board.decide(changed.id, false)
  expect(connections.read('demo')).toEqual({ Unity: UNITY, Web: other.connection!.server })
  expect(connections.read('Second')).toEqual({ Unity: UNITY })

  // The same settings again would change nothing. More tools would.
  expect(await propose({ name: 'Unity' })).toMatchObject({ result: { isError: true, content: [{ text: expect.stringContaining('get_scene, save') }] } })
  expect(find(card.id).decisions).toEqual([])
  expect(await propose({ name: 'Unity', command: 'uvx', args: ['unity server'], allowed_tools: ['get_scene', 'save', 'play'] }))
    .not.toHaveProperty('result.isError')
  board.decide(find(card.id).decisions[0].id, false)
  expect(runner.runningCount).toBe(0)

  await board.reply(card.id, 'Go on')
  await waitForEnd(card.id)
  expect(read('prompt.txt')).toMatch(/- approved: connection to the MCP server Unity\n- approved: [^]*Web\n- rejected: [^]*Unity\n- rejected: [^]*Unity\n\nGo on$/)
})

test('all providers read the same project, but only their own notes', async () => {
  writeNotes('Projects/Demo/MEMORY.md', 'Shared notes')
  writeNotes('Claude/MEMORY.md', 'For Claude')
  writeNotes('Gemini/MEMORY.md', 'For Gemini')
  const card = create('Task')
  const prompts: string[] = []
  for (const agent of ['quick', 'other']) {
    await board.start(card.id, agent)
    await waitForEnd(card.id)
    prompts.push(read('prompt.txt'))
  }

  expect(prompts.map((x) => ['Shared notes', 'For Claude', 'For Gemini'].map((y) => x.includes(y))))
    .toEqual([[true, true, false], [true, false, true]])

  // A session without a list has no project, only the notes of its provider.
  await waitForEnd(await board.startNew({ agentId: 'quick', prompt: 'Hello', kind: 'general', folder: null }))
  expect(read('prompt.txt')).toContain('For Claude')
  expect(read('prompt.txt')).not.toContain('Shared notes')
  expect(read('prompt.txt')).toMatch(/\n\nHello$/)
})

test('a list name can not lead out of the main folder', async () => {
  writeNotes('../MEMORY.md', 'Private')
  board.renameList(todo(), '../..')
  const card = create('Task')

  await board.start(card.id, 'quick')
  await waitForEnd(card.id)

  expect(read('prompt.txt')).toBe('Task: Task')
})

test('the notes name the folder for code', async () => {
  const project = join(root, 'code project')
  mkdirSync(project)
  expect(create('Before').kind).toBe('general')
  writeNotes('Projects/Demo/MEMORY.md', `# Demo\n- **Proje klasörü:** \`${project}\` (main)\n- Other`)
  const card = create('Task')
  expect(card).toMatchObject({ kind: 'code', folder: null })

  await board.start(card.id, 'where')
  await waitForEnd(card.id)
  expect(read('folder.txt').trim()).toBe(project)
  expect(read('arguments.txt')).toContain('--code')

  // The conversation goes on in the same folder, even when the card belongs to another project now.
  board.move(card.id, board.getLists()[1].id, 0)
  await board.reply(card.id, 'And now?')
  await waitForEnd(card.id)
  expect(read('folder.txt').trim()).toBe(project)
  await refused('folderNotFound', () => board.start(card.id, 'where'))
})

test('home and missing folders in the notes give no access to code', () => {
  for (const folder of ['~', '/', '/no/such/folder']) {
    writeNotes('Projects/Demo/MEMORY.md', `Proje klasörü: ${folder}`)
    expect(board.getLists()[0].context.projectFolder).toBeNull()
  }
})

test('all projects from code folders, project notes and cards are listed once', () => {
  const local = join(root, 'projects', 'MonetPlatformer')
  const external = join(root, 'volumes', 'Anchor')
  const picked = join(root, 'other', 'Zebra')
  for (const folder of [local, external, picked, join(root, 'projects', '.hidden')]) {
    mkdirSync(folder, { recursive: true })
  }
  writeFileSync(join(root, 'projects', 'notes.txt'), 'not a folder')
  symlinkSync(external, join(root, 'projects', 'AnchorLink'))

  // A rule with an example path does not hide the real folder in MEMORY.md.
  writeNotes('Projects/ExternalGame/CLAUDE.md', 'Format: `Proje klasörü: <path>`')
  writeNotes('Projects/ExternalGame/MEMORY.md', `Proje klasörü: ${external}`)
  writeNotes('Projects/MonetPlatformer/MEMORY.md', `Proje klasörü: ${local}`)
  writeNotes('Projects/Unmounted/MEMORY.md', `Proje klasörü: ${join(root, 'missing')}`)
  board.create(todo(), { title: 'Custom', description: '', kind: 'code', folder: picked })

  expect(board.getProjects()).toEqual([external, local, picked])

  events = []
  board.publishProjects()
  const event = events.find((x) => x.type === 'projects')!
  expect(event).toEqual({
    type: 'projects',
    projects: [external, local, picked],
    listNames: ['ExternalGame', 'MonetPlatformer', 'Unmounted']
  })
  const loaded = { ...emptyBoard, isLoaded: true }
  expect(boardReducer(loaded, { type: 'event', event })).toMatchObject({
    projects: [external, local, picked],
    listNames: ['ExternalGame', 'MonetPlatformer', 'Unmounted']
  })
})

test('moving a card starts nothing', () => {
  const card = create('Task')
  create('Other')
  const [first, second] = board.getLists()

  board.move(card.id, first.id, 1)
  expect(board.getCards().map((x) => x.title)).toEqual(['Other', 'Task'])

  board.move(card.id, second.id, 0)
  expect(find(card.id)).toMatchObject({ listId: second.id, position: 0 })
  expect(board.getSessions(card.id)).toEqual([])
})

test('lists can be added, renamed, moved and removed', async () => {
  board.addList(' Later ')
  const added = board.getLists().at(-1)!
  board.renameList(added.id, 'Ideas')
  board.moveList(added.id, 0)
  expect(board.getLists()[0]).toMatchObject({ id: added.id, name: 'Ideas' })

  const card = create('Task')
  await refused('listNotEmpty', () => board.removeList(added.id))
  board.remove(card.id)
  board.removeList(added.id)

  expect(board.getLists().map((x) => x.name)).not.toContain('Ideas')
  await refused('invalidList', () => board.addList(' '))
})

test('a reply continues the same session', async () => {
  const card = create('Task')
  await board.start(card.id, 'quick')
  await waitForEnd(card.id)

  await board.reply(card.id, 'And now?')
  await waitForEnd(card.id)

  expect(read('arguments.txt')).toContain('--resume conversation-1')
  expect(read('prompt.txt')).toBe('And now?')
  const history = board.getSessions(card.id)
  expect(history).toHaveLength(1)
  expect(history[0].steps).toHaveLength(4)
})

test('stopping ends the agent and the commands it started', async () => {
  const card = create('Task')
  await board.start(card.id, 'slow')
  await refused('cardRunning', () => board.start(card.id, 'quick'))
  await refused('cardRunning', () => board.remove(card.id))
  await expect.poll(() => read('child.txt')).toMatch(/\d+\n/)

  await board.stop(card.id)

  expect(find(card.id).session?.state).toBe('stopped')
  await expect.poll(() => isAlive(Number(read('child.txt')))).toBe(false)
})

test('too many agents are refused', async () => {
  for (const agent of ['slow', 'slow2']) {
    await board.start(create(agent).id, agent)
  }

  const card = create('Third')
  await refused('tooManyRunning', () => board.start(card.id, 'slow3'))

  expect(find(card.id).session).toBeNull()
})

test('code cards share no folder', async () => {
  const project = join(root, 'project', 'src')
  mkdirSync(project, { recursive: true })
  const first = board.create(todo(), { title: 'First', description: '', kind: 'code', folder: dirname(project) })
  const second = board.create(todo(), { title: 'Second', description: '', kind: 'code', folder: project })

  await board.start(first.id, 'slow')

  await refused('folderBusy', () => board.start(second.id, 'slow2'))
})

test('the home folder is refused', async () => {
  for (const folder of ['~', '/', 'relative', '/no/such/folder']) {
    await refused('folderNotFound', () => board.create(todo(), { title: 'Task', description: '', kind: 'code', folder }))
  }
})

test('a failing command shows its error output', async () => {
  const card = create('Task')
  await board.start(card.id, 'broken')

  expect(await waitForEnd(card.id)).toMatchObject({ state: 'failed', error: 'not signed in' })
})

test('the quota is read after a run when the output leaves it out', async () => {
  const quotas = () => events.filter((x) => x.type === 'quota')
  const failing = create('Failing')
  await board.start(failing.id, 'unmetered')
  expect((await waitForEnd(failing.id)).state).toBe('finished')
  await expect.poll(() => existsSync(join(root, 'calls.txt'))).toBe(true)
  expect(quotas()).toEqual([])

  const card = create('Task')
  await board.start(card.id, 'metered')
  expect((await waitForEnd(card.id)).state).toBe('finished')
  await expect.poll(quotas).toEqual([{ type: 'quota', provider: 'metered', windows: [{ name: 'five_hour', utilization: 0.25 }] }])
})

test('a missing command is refused and can be tried again', async () => {
  const card = create('Task')

  await refused('commandNotFound', () => board.start(card.id, 'missing'))
  await board.start(card.id, 'quick')

  expect((await waitForEnd(card.id)).state).toBe('finished')
})

function writeScript(name: string, body: string): string {
  const path = join(root, name)
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  return path
}

async function callTool(access: ToolAccess, method: string, params: object): Promise<unknown> {
  const response = await fetch(access.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${access.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  })
  return response.ok ? response.json() : response.status
}

function writeNotes(name: string, text: string): void {
  const file = join(root, 'main', name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

function writeConnections(content: object): void {
  writeFileSync(join(root, 'data/mcp.json'), JSON.stringify(content))
}

function read(name: string): string {
  return readFileSync(join(root, name), 'utf8')
}

function todo(): number {
  return board.getLists()[0].id
}

function create(title: string): CardView {
  return board.create(todo(), { title, description: '' })
}

function find(id: number): CardView {
  return board.getCards().find((x) => x.id === id)!
}

async function waitForEnd(cardId: number): Promise<SessionView> {
  for (let attempt = 0; attempt < 200 && runner.isRunning(cardId); attempt++) {
    await delay(20)
  }

  return find(cardId).session!
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function refused(code: BoardErrorCode, action: () => unknown): Promise<void> {
  await expect((async () => action())()).rejects.toMatchObject({ code })
}
