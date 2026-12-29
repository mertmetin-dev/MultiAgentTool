import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { antigravityProvider } from '../src/main/agents/antigravity'
import { claudeProvider } from '../src/main/agents/claude'
import type { AgentOptions } from '../src/main/agents/options'
import { AgentRunner } from '../src/main/board/agentRunner'
import { AppearanceStore } from '../src/main/board/appearanceStore'
import { AppFolders } from '../src/main/board/appFolders'
import { BoardService } from '../src/main/board/boardService'
import { BoardTools, type ToolAccess } from '../src/main/board/boardTools'
import { Connections } from '../src/main/board/connections'
import { Database } from '../src/main/board/database'
import { EffortStore } from '../src/main/board/effortStore'
import { OrchestratorStore } from '../src/main/board/orchestratorStore'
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
  // With the file "low", only a twentieth is left.
  const low = usage.replace('0.75', '0.05')
  const metered = writeScript('metered',
    `if [ "$2" = /usage ]; then\ncat > /dev/null\nif [ -e '${root}/low' ]; then echo '${low}'; else echo '${usage}'; fi\nelse\n${ANSWER}\nfi`)
  const unmetered = writeScript('unmetered', `if [ "$2" = /usage ]; then\necho x >> '${root}/calls.txt'\nexit 1\nfi\n${ANSWER}`)
  // Agents that work until the test lets them end, by the name of their card. The orchestrator also saves what it was told.
  const wait = 'for i in $(seq 500); do [ -e "$1" ] && break; sleep 0.02; done; rm -f "$1"'
  const worker = writeScript('worker', `input=$(cat)\nname=$(echo "$input" | sed -n 's/.*Task: \\([A-Z]\\).*/\\1/p' | tail -1)
echo "$input" > '${root}/'$name.prompt\necho "$@" > '${root}/'$name.arguments\nset -- '${root}/'$name.end\n${wait}
[ -e '${root}/fail' ] && { rm '${root}/fail'; echo broken >&2; exit 1; }\n${ANSWER}`)
  const boss = writeScript('boss', `cat > '${root}/boss.prompt'\necho "$@" > '${root}/boss.arguments'\necho x >> '${root}/boss.turns'
set -- '${root}/boss.end'\n${wait}\n${ANSWER}`)
  // With the file "stuck", it ends at a command that is not open, without an answer.
  const gemini = writeScript('gemini', `echo "$@" > '${root}/arguments.txt'
echo '{"event":"init","conversation_id":"ag-1"}'
if [ -e '${root}/stuck' ]; then
echo '{"event":"step_update","step_update":{"step_index":1,"state":"ERROR","step_type":"tool","tool_name":"run_command","tool_info":{"parameters":{"CommandLine":"'"$(cat '${root}/stuck')"'"}}}}'
echo '{"event":"result","result":{"status":"SUCCESS","denied_actions":[{"action":"command"}]}}'
exit
fi
echo '{"event":"step_update","step_update":{"step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"done"}}'
echo '{"event":"result","result":{"status":"SUCCESS"}}'`)
  const commands = { boss, worker, quick, other: quick, gemini, where, slow, slow2: slow, slow3: slow, broken, metered, unmetered, missing: 'no-such-command-here' }
  const names = Object.keys(commands)
  const getProvider = (name: string) =>
    name === 'gemini' ? { ...antigravityProvider, quota: undefined }
      : name.endsWith('metered') ? { ...claudeProvider, quota: antigravityProvider.quota }
        : { ...claudeProvider, quota: undefined }

  const rule = (name: string) => ({
    open: { allow: [`open-${name}`], deny: [], note: '' }, blocked: { allow: [], deny: [`no-${name}`], note: '' }
  })
  const codePermissions = { deleteFiles: rule('delete'), commit: rule('commit'), push: rule('push') }
  const options: AgentOptions = {
    maxParallel: 2,
    orchestrator: { agent: 'boss', maxAgents: 2 },
    mainFolder: join(root, 'main'),
    projectsFolder: 'Projects',
    codeFolders: [join(root, 'projects')],
    contextFiles: ['CLAUDE.md', 'MEMORY.md'],
    list: names.map((x) => ({
      id: x, name: x, provider: x, model: x === 'gemini' ? 'gemini-4-carbon-high' : 'test',
      ...(x === 'quick' || x === 'boss' ? { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] as const, defaultEffort: 'medium' as const } : {}),
      ...(x === 'worker' ? { efforts: ['low', 'medium', 'high', 'xhigh'] as const, defaultEffort: 'medium' as const } : {}),
      ...(x === 'gemini' ? { efforts: ['low', 'medium', 'high'] as const, defaultEffort: 'high' as const, needsReason: true } : {})
    })),
    providers: Object.fromEntries(Object.entries(commands).map(([name, command]) => [name, {
      name, color: '#000000', folder: name === 'quick' ? 'Claude' : 'Gemini', command,
      codeArgs: ['--code'], readArgs: ['--read'], ...(name === 'gemini' ? { codeRules: { allow: [], deny: [] } } : {}),
      codeNote: 'Rules.', codePermissions, limits: { args: ['--limited'], builds: ['no-build'] }
    }]))
  }

  const folders = new AppFolders(join(root, 'data'))
  db = new Database(folders.database)
  connections = new Connections(folders.connections, folders.knownTools)
  tools = new BoardTools({
    getLists: () => board.getLists(),
    create: (listId, input) => board.create(listId, input),
    proposeDecision: (cardId, listId, text) => board.proposeDecision(cardId, listId, text),
    getServers: () => connections.getServers(),
    proposeConnection: (...proposal) => board.proposeConnection(...proposal),
    requestPermission: (...request) => board.requestPermission(...request),
    orchestrator: { describeTools: () => board.orchestrator.describeTools(), callTool: (...call) => board.orchestrator.callTool(...call) }
  })
  await tools.open()
  runner = new AgentRunner(db, options, Object.fromEntries(names.map((x) => [x, getProvider(x)])), folders, tools, connections, (x) => events.push(x))
  board = new BoardService(
    db, runner, options, new ProjectContexts(options), connections, new PermissionStore(folders.permissions),
    new OrchestratorStore(folders.orchestrator, options), new EffortStore(folders.efforts, options),
    new AppearanceStore(folders.appearance), (x) => events.push(x))
  board.addList('Demo')
  board.addList('Second')
})

afterEach(async () => {
  await runner.stopAll()
  tools.close()
  db.close()
  rmSync(root, { recursive: true })
})

test('a session without a card or folder may read the notes and the projects, a card of a list may not', async () => {
  const code = join(root, 'projects/TowerDefense')
  const notes = join(root, 'main/Projects/TowerDefense')
  mkdirSync(code, { recursive: true })
  mkdirSync(join(root, 'projects/.secret'), { recursive: true })
  mkdirSync(notes, { recursive: true })
  writeFileSync(join(notes, 'MEMORY.md'), `Proje klasörü: ${code}\n`)
  const readFolders = () => [join(root, 'main'), code].map((x) => read('arguments.txt').includes(`--add-dir ${x}`))

  board.setPermission('deleteFiles', true)
  const id = await board.startNew({ agentId: 'quick', prompt: 'Where did we leave off?', folder: null })
  await waitForEnd(id)
  expect(readFolders()).toEqual([true, true])
  expect(read('arguments.txt')).toContain('--read')
  expect(read('arguments.txt')).not.toContain('--code')
  expect(read('arguments.txt')).not.toContain('open-delete')
  expect(read('arguments.txt')).not.toContain('.secret')
  expect(read('prompt.txt')).toContain(`- TowerDefense: notes in ${notes}, code in ${code}`)

  await board.reply(id, 'Go on')
  await waitForEnd(id)
  expect(readFolders()).toEqual([true, true])

  const card = create('Listed')
  await board.start(card.id, 'quick')
  await waitForEnd(card.id)
  expect(readFolders()).toEqual([false, false])

  const coding = await board.startNew({ agentId: 'quick', prompt: 'Change it', folder: code })
  await waitForEnd(coding)
  expect(readFolders()).toEqual([false, false])
})

test('a list without code works in the folder of its notes, and without one in a folder of the card', async () => {
  const loose = create('Loose')
  await board.start(loose.id, 'where')
  await waitForEnd(loose.id)
  expect(read('folder.txt').trim()).toBe(join(root, 'data/workspaces', String(loose.id)))
  expect(read('arguments.txt')).toContain('--code')

  // Without any notes file, the folder alone is enough.
  const notes = join(root, 'main/Projects/Demo')
  mkdirSync(notes, { recursive: true })
  expect(board.getLists()[0].context).toEqual({ source: null, projectFolder: null, missingFolder: null, folder: notes })
  const card = create('Task')
  await board.start(card.id, 'where')
  await waitForEnd(card.id)
  expect(read('folder.txt').trim()).toBe(notes)

  // The conversation of the first card stays where it started.
  await board.reply(loose.id, 'Go on')
  await waitForEnd(loose.id)
  expect(read('folder.txt').trim()).toBe(join(root, 'data/workspaces', String(loose.id)))

  writeNotes('Projects/Demo/MEMORY.md', 'Notes')
  await board.start(card.id, 'quick')
  await waitForEnd(card.id)
  expect(read('prompt.txt')).toContain('The project notes are files of your current folder')

  writeNotes('Projects/Demo/MEMORY.md', `Proje klasörü: ${join(root, 'not mounted')}`)
  await refused('folderNotFound', () => board.start(card.id, 'where'))
  await refused('folderNotFound', () => board.startNew({ agentId: 'quick', prompt: 'Task', folder: join(root, 'not mounted') }))
})

test('creating a card starts nothing', () => {
  expect(create('Task')).toMatchObject({ listId: todo(), session: null })
  expect(runner.runningCount).toBe(0)
})

test('starting an agent sends the task and stores the answer', async () => {
  const card = board.create(todo(), { title: 'Title', description: 'Details' })

  await board.start(card.id, 'quick')
  const session = await waitForEnd(card.id)

  expect(session.state).toBe('finished')
  expect(read('prompt.txt')).toBe('Task: Title\n\nDetails\n\nRules.')
  expect(read('arguments.txt')).toContain('--code')
  const history = board.getSessions(card.id)
  expect(history).toHaveLength(1)
  expect(history[0].steps.map((x) => x.kind)).toEqual(['user', 'text'])
})

test('a note for the agent follows the text of the card and does not change the card', async () => {
  const card = board.create(todo(), { title: 'Title', description: 'Details' })
  await board.start(card.id, 'quick', ' Only the login page\n')
  await waitForEnd(card.id)

  expect(read('prompt.txt')).toBe('Task: Title\n\nDetails\n\nOnly the login page\n\nRules.')
  expect(board.getSessions(card.id)[0].steps[0]).toMatchObject({ kind: 'user', body: 'Task: Title\n\nDetails\n\nOnly the login page' })
  expect(find(card.id)).toMatchObject({ title: 'Title', description: 'Details' })

  const short = create('Short')
  await board.start(short.id, 'quick', ' ')
  await waitForEnd(short.id)
  expect(read('prompt.txt')).toBe('Task: Short\n\nRules.')
})

test('a session can start without a card on the board', async () => {
  const id = await board.startNew({ agentId: 'quick', prompt: ' First line\nmore ', folder: null })
  await waitForEnd(id)

  expect(read('prompt.txt')).toBe('First line\nmore\n\nRules.')
  expect(find(id)).toMatchObject({ title: 'First line', listId: null, session: { state: 'finished' } })
})

test('a session that cannot start leaves nothing behind', async () => {
  await refused('commandNotFound', () =>
    board.startNew({ agentId: 'missing', prompt: 'Task', folder: null }))
  await refused('invalidCard', () => board.startNew({ agentId: 'quick', prompt: ' ', folder: null }))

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
  expect(upgraded.getCards()).toMatchObject([{ id: 1, title: 'Kept', doneAt: null, archivedAt: null, session: { state: 'finished' } }])
  // The first lists of that version go, unless there are cards in them.
  expect(upgraded.getLists().map((x) => x.name)).toEqual(['Yapılacaklar', 'Universal'])
  // The number of a deleted card is not used again.
  expect(upgraded.addCard(null, { title: 'New', description: '', folder: null })).toBe(8)
  upgraded.removeCard(1)
  expect(upgraded.getHistory(1)).toEqual([])
  upgraded.close()
})

test('an agent can add a card, but only while it runs', async () => {
  const access = tools.grant({ cardId: 1, listId: todo(), isOrchestrator: false })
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
  expect(board.getLists()[0].context)
    .toEqual({ source: 'Projects/demo', projectFolder: null, missingFolder: null, folder: join(root, 'main/Projects/demo') })

  writeNotes('Projects/demo/MEMORY.md', 'New notes')
  await board.start(card.id, 'quick')
  await waitForEnd(card.id)

  expect(read('prompt.txt')).toMatch(/<own_notes>[^]*Own notes[^]*<\/own_notes>[^]*<project_notes>[^]*Rules[^]*New notes[^]*<\/project_notes>[^]*\n\nTask: Task\n\nRules\.$/)
  expect(read('prompt.txt')).not.toContain('other one')
  expect(board.getSessions(card.id)[0].steps[0]).toMatchObject({ kind: 'user', title: 'Claude · Projects/demo', body: 'Task: Task' })

  await board.reply(card.id, 'And now?')
  await waitForEnd(card.id)
  expect(read('prompt.txt')).toBe('And now?\n\nRules.')
})

test('a proposed decision reaches the notes only when the user approves it', async () => {
  const notes = '# Demo\n\nOld line\n\n## Log\n- first\n'
  const file = 'main/Projects/Demo/MEMORY.md'
  writeNotes('Projects/Demo/MEMORY.md', notes)
  const card = create('Task')
  await board.start(card.id, 'quick')
  await waitForEnd(card.id)
  const access = tools.grant({ cardId: card.id, listId: todo(), isOrchestrator: false })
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
  expect(read('prompt.txt')).toMatch(/- approved: Save as JSON[^]*- rejected: Use XML[^]*\n\nGo on\n\nRules\.$/)
  expect(board.getSessions(card.id)[0].steps.findLast((x) => x.kind === 'user')).toMatchObject({ title: '', body: 'Go on' })
  await board.reply(card.id, 'More')
  await waitForEnd(card.id)
  expect(read('prompt.txt')).toBe('More\n\nRules.')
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

test('cards get the MCP servers of their project', async () => {
  writeConnections({ mcpServers: { Unity: UNITY, Other: UNITY }, projects: { demo: { mcpServers: ['Unity'] } } })
  const project = join(root, 'project')
  mkdirSync(project)
  const code = board.create(todo(), { title: 'Code', description: '', folder: project })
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
  const plain = create('Task')
  await board.start(plain.id, 'quick')
  await waitForEnd(plain.id)
  expect(read('arguments.txt')).toContain('Unity')

  const elsewhere = board.create(second(), { title: 'Elsewhere', description: '' })
  await board.start(elsewhere.id, 'quick')
  await waitForEnd(elsewhere.id)
  expect(read('arguments.txt')).not.toContain('Unity')
})

test('everything is blocked until the user opens it', async () => {
  const project = join(root, 'project')
  mkdirSync(project)
  const card = board.create(todo(), { title: 'Code', description: '', folder: project })
  const run = async () => {
    await board.start(card.id, 'quick')
    await waitForEnd(card.id)
    return read('arguments.txt').match(/\b(open|no)-\w+/g)
  }
  expect(await run()).toEqual(['no-delete', 'no-commit', 'no-push'])

  board.setPermission('commit', true)
  expect(board.getSettings().permissions).toEqual({ deleteFiles: false, commit: true, push: false, publishArtifacts: false })
  expect(await run()).toEqual(['no-delete', 'open-commit', 'no-push'])
  board.setPermission('commit', false)
  expect(await run()).toEqual(['no-delete', 'no-commit', 'no-push'])

  for (const text of ['{', '[]', 'null', '{"push":"yes","commit":1}']) {
    writeFileSync(join(root, 'data/permissions.json'), text)
    expect(await run()).toEqual(['no-delete', 'no-commit', 'no-push'])
  }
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
  const card = board.create(todo(), { title: 'Code', description: '', folder: project })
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
  const access = tools.grant({ cardId: card.id, listId: todo(), isOrchestrator: false })
  expect(await callTool(access, 'tools/list', {})).toHaveProperty('result.tools.length', 3)
})

test('a proposed connection is saved only when the user approves it', async () => {
  writeConnections({ mcpServers: { Unity: UNITY }, projects: { Second: { mcpServers: ['Unity'] } } })
  const before = read('data/mcp.json')
  const card = create('Task')
  await board.start(card.id, 'quick')
  await waitForEnd(card.id)
  const access = tools.grant({ cardId: card.id, listId: todo(), isOrchestrator: false })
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
  expect(read('prompt.txt'))
    .toMatch(/- approved: connection to the MCP server Unity\n- approved: [^]*Web\n- rejected: [^]*Unity\n- rejected: [^]*Unity\n\nGo on\n\nRules\./)
})

test('a session goes on with exactly what the user allowed', async () => {
  const project = join(root, 'project')
  mkdirSync(project)
  const card = board.create(todo(), { title: 'Code', description: '', folder: project })
  await board.start(card.id, 'quick')
  await waitForEnd(card.id)
  const owner = { cardId: card.id, listId: todo(), isOrchestrator: false }
  const access = tools.grant({ ...owner, canAsk: true })
  const ask = (action: string, target: string) =>
    callTool(access, 'tools/call', { name: 'request_permission', arguments: { action, target, reason: 'Needed' } })

  // What the settings close, what is more than one command, and what is too much, is not even asked.
  for (const [action, target] of [
    ['command', 'rm a'], ['command', '/bin/rm a'], ['command', 'git commit -m x'], ['command', 'git -c a=b push'], ['command', 'git -C /a log'],
    ['command', 'npm ci && ls'], ['command', 'ls *'], ['command', 'echo $HOME'], ['command', ' '], ['other', 'a'],
    ['read', 'notes.md'], ['read', '/'], ['write', dirname(process.env.HOME!)], ['write', '/tmp/../'], ['read', '/a/*']
  ]) {
    expect(await ask(action, target), target).toMatchObject({ result: { isError: true } })
  }
  expect(find(card.id).decisions).toEqual([])

  const closed = tools.grant(owner)
  expect(await callTool(closed, 'tools/call', { name: 'request_permission', arguments: {} })).toHaveProperty('error')
  expect(JSON.stringify(await callTool(closed, 'tools/list', {}))).not.toContain('request_permission')
  expect(JSON.stringify(await callTool(access, 'tools/list', {}))).toContain('request_permission')

  for (const [action, target] of [['command', 'npm install a,b'], ['command', 'npm install a,b'], ['write', '/other/x/../y'], ['command', 'make']]) {
    expect(await ask(action, target)).not.toHaveProperty('result.isError')
  }
  const [install, write, make] = find(card.id).decisions
  expect([install, write, make].map((x) => x.permission)).toEqual([
    { action: 'command', target: 'npm install a,b' }, { action: 'write', target: '/other/y' }, { action: 'command', target: 'make' }
  ])

  // Nothing starts before the last answer.
  await board.decide(install.id, true)
  await board.decide(make.id, false)
  expect(runner.runningCount).toBe(0)

  // An agent that is in the way does not use up the answer.
  const other = board.create(todo(), { title: 'Other', description: '', folder: project })
  await board.start(other.id, 'slow')
  await refused('folderBusy', () => board.decide(write.id, true))
  expect(find(card.id).decisions.map((x) => x.id)).toEqual([write.id])
  await board.stop(other.id)

  await board.decide(write.id, true)
  await waitForEnd(card.id)
  expect(read('arguments.txt')).toContain('--resume conversation-1')
  expect(read('arguments.txt')).toContain('{"permissions":{"allow":["Bash(npm install a,b)","Edit(//other/y)","Edit(//other/y/**)"]}}')
  expect(read('prompt.txt')).toMatch(/- approved: permission to run the command `npm install a,b`\n- approved: [^]*- rejected: [^]*`make`\n\nGo on with the task\./)
  expect(await ask('command', 'npm install a,b')).toMatchObject({ result: { isError: true, content: [{ text: expect.stringContaining('already') }] } })

  // It lasts as long as the conversation, and a new one also drops what nobody answered.
  await board.reply(card.id, 'More')
  await waitForEnd(card.id)
  expect(read('arguments.txt')).toContain('Bash(npm install a,b)')
  await ask('command', 'make')
  await board.start(card.id, 'quick')
  await waitForEnd(card.id)
  expect(read('arguments.txt')).not.toContain('npm install')
  expect(find(card.id).decisions).toEqual([])
})

test('an agent that is allowed something while it works goes on after its turn', async () => {
  const project = join(root, 'project')
  mkdirSync(project)
  const card = board.create(todo(), { title: 'A', description: '', folder: project })
  await board.start(card.id, 'worker')
  await expect.poll(() => exists('A.arguments')).toBe(true)
  expect(board.requestPermission(card.id, { action: 'command', target: 'make' }, 'Needed')).toBeNull()
  await board.decide(find(card.id).decisions[0].id, true)
  expect(board.getSessions(card.id)[0].steps.filter((x) => x.kind === 'user')).toHaveLength(1)

  writeFileSync(join(root, 'A.end'), '')
  // The next prompt names no card.
  await expect.poll(() => exists('.arguments') && read('.arguments')).toContain('Bash(make)')
  writeFileSync(join(root, '.end'), '')
  expect((await waitForEnd(card.id)).state).toBe('finished')
  expect(board.getSessions(card.id)[0].steps.filter((x) => x.kind === 'user')).toHaveLength(2)
})

test('a run that ended at a missing permission asks for it instead of failing', async () => {
  const project = join(root, 'project')
  mkdirSync(project)
  const card = board.create(todo(), { title: 'Code', description: '', folder: project })
  writeFileSync(join(root, 'stuck'), 'make all')
  await board.start(card.id, 'gemini')
  expect(await waitForEnd(card.id)).toMatchObject({ state: 'finished', error: null })
  const [request] = find(card.id).decisions
  expect(request).toMatchObject({ text: '', permission: { action: 'command', target: 'make all' } })

  rmSync(join(root, 'stuck'))
  await board.decide(request.id, true)
  await waitForEnd(card.id)
  expect(read('arguments.txt')).toContain('command(make all)')
  expect(read('arguments.txt')).toContain('--conversation ag-1')

  // Closed in the settings, so there is nothing to ask.
  writeFileSync(join(root, 'stuck'), 'git push')
  await board.start(card.id, 'gemini')
  expect(await waitForEnd(card.id)).toMatchObject({ state: 'failed', error: expect.stringContaining('command') })
  expect(find(card.id).decisions).toEqual([])
})

test('a task that waits for a permission holds the ones behind it', async () => {
  const { call, orchestrate, end, endTurn, getStates } = useOrchestrator()
  const [a, b] = ['A', 'B'].map(createCode)
  await orchestrate(a.id)
  void board.orchestrate(b.id)
  await call('assign_task', { task: a.id, agent: 'worker', access: 'project' })
  await call('assign_task', { task: b.id, agent: 'worker', access: 'project' })
  await endTurn()
  await expect.poll(() => exists('A.arguments')).toBe(true)

  const ask = (target: string) => expect(board.requestPermission(a.id, { action: 'command', target }, 'Needed')).toBeNull()
  ask('make')
  await end('A')
  await expect.poll(getStates).toEqual(['failed', 'waiting'])
  await expect.poll(() => read('boss.prompt')).toContain('waits for a permission from the user')
  await endTurn()

  await board.decide(find(a.id).decisions[0].id, true)
  expect(getStates()).toEqual(['running', 'waiting'])
  await expect.poll(() => exists('.arguments') && read('.arguments')).toContain('Bash(make)')

  // The orchestrator hears about a refusal, because then nobody goes on.
  ask('make test')
  await end('')
  await expect.poll(getStates).toEqual(['failed', 'waiting'])
  await expect.poll(() => read('boss.prompt')).toContain('waits for a permission from the user')
  await endTurn()
  await board.decide(find(a.id).decisions[0].id, false)
  await expect.poll(() => read('boss.prompt')).toContain('The user did not allow')
  expect(getStates()).toEqual(['failed', 'waiting'])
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
  await waitForEnd(await board.startNew({ agentId: 'quick', prompt: 'Hello', folder: null }))
  expect(read('prompt.txt')).toContain('For Claude')
  expect(read('prompt.txt')).not.toContain('Shared notes\n')
  expect(read('prompt.txt')).toMatch(/\n\nHello(\n\nRules\.)?$/)
})

test('a list name can not lead out of the main folder', async () => {
  writeNotes('../MEMORY.md', 'Private')
  board.renameList(todo(), '../..')
  const card = create('Task')

  await board.start(card.id, 'quick')
  await waitForEnd(card.id)

  expect(read('prompt.txt')).toBe('Task: Task\n\nRules.')
})

test('the notes name the folder for code', async () => {
  const project = join(root, 'code project')
  mkdirSync(project)
  writeNotes('Projects/Demo/MEMORY.md', `# Demo\n- **Proje klasörü:** \`${project}\` (main)\n- Other`)
  const card = create('Task')
  expect(card).toMatchObject({ folder: null })

  await board.start(card.id, 'where')
  await waitForEnd(card.id)
  expect(read('folder.txt').trim()).toBe(project)
  expect(read('arguments.txt')).toContain('--code')

  // The conversation goes on in the same folder, even when the card belongs to another project now.
  board.move(card.id, board.getLists()[1].id, 0)
  await board.reply(card.id, 'And now?')
  await waitForEnd(card.id)
  expect(read('folder.txt').trim()).toBe(project)
  // A new session belongs to the other project.
  await board.start(card.id, 'where')
  await waitForEnd(card.id)
  expect(read('folder.txt').trim()).toBe(join(root, 'data/workspaces', String(card.id)))
})

test('home and missing folders in the notes give no access to code', () => {
  for (const folder of ['~', '/', '/no/such/folder']) {
    writeNotes('Projects/Demo/MEMORY.md', `Proje klasörü: ${folder}`)
    expect(board.getLists()[0].context.projectFolder).toBeNull()
  }
})

test('a code folder of the notes that can not be reached is named until it is back', async () => {
  const code = join(root, 'volumes/disk/Game')
  const context = () => board.getLists()[0].context
  const card = create('Task')
  await refused('noProjectFolder', () => board.orchestrate(card.id))
  writeNotes('Projects/Demo/MEMORY.md', 'No code here')
  expect(context()).toMatchObject({ projectFolder: null, missingFolder: null })

  writeNotes('Projects/Demo/MEMORY.md', `Proje klasörü: \`${code}\``)
  expect(context()).toMatchObject({ projectFolder: null, missingFolder: code })
  await refused('projectFolderMissing', () => board.orchestrate(card.id))
  expect(runner.runningCount).toBe(0)

  mkdirSync(code, { recursive: true })
  expect(context()).toMatchObject({ projectFolder: code, missingFolder: null })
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
  board.create(todo(), { title: 'Custom', description: '', folder: picked })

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

test('done cards can be archived and come back with their sessions', async () => {
  const [a, b, c] = ['A', 'B', 'C'].map(create)
  const getShown = () => events.reduce((state, event) => boardReducer(state, { type: 'event', event }), { ...emptyBoard, isLoaded: true }).order[todo()]
  await board.start(a.id, 'quick')
  await waitForEnd(a.id)
  // Only the user decides that a card is done.
  expect(find(a.id).doneAt).toBeNull()

  board.setDone(a.id, true)
  board.setDone(b.id, true)
  board.setDone(b.id, false)
  board.archiveDone(todo())
  expect(board.getCards().map((x) => [x.title, x.doneAt !== null, x.archivedAt !== null])).toEqual(
    expect.arrayContaining([['A', true, true], ['B', false, false], ['C', false, false]]))
  // The others move up, also on the screen.
  board.update(b.id, { title: 'B2', description: '', folder: null })
  expect(getShown()).toEqual([b.id, c.id])
  board.move(c.id, todo(), 0)
  expect(getShown()).toEqual([c.id, b.id])

  await refused('cardArchived', () => board.start(a.id, 'quick'))
  await refused('cardArchived', () => board.reply(a.id, 'More'))
  await refused('cardArchived', () => board.move(a.id, second(), 0))
  for (const card of [b, c]) {
    board.remove(card.id)
  }
  await refused('listNotEmpty', () => board.removeList(todo()))

  const last = create('D')
  board.setArchived(a.id, false)
  expect(getShown()).toEqual([last.id, a.id])
  expect(board.getSessions(a.id)).toHaveLength(1)
  expect(find(a.id)).toMatchObject({ archivedAt: null, doneAt: expect.any(String) })
  // There is something left to do.
  await board.start(a.id, 'slow')
  expect(find(a.id).doneAt).toBeNull()
  await refused('cardRunning', () => board.setDone(a.id, true))
  await refused('cardRunning', () => board.setArchived(a.id, true))
})

test('a board of version 7 keeps its cards', () => {
  const file = join(root, 'seven.db')
  new Database(file).close()
  const old = new DatabaseSync(file)
  old.exec(`ALTER TABLE cards DROP COLUMN doneAt; ALTER TABLE cards DROP COLUMN archivedAt; ALTER TABLE sessions DROP COLUMN effort;
    ALTER TABLE decisions DROP COLUMN permission; ALTER TABLE lists DROP COLUMN color;
    INSERT INTO cards (title, description, kind, position, createdAt) VALUES ('Kept', '', 'general', 0, ''); PRAGMA user_version = 7;`)
  old.close()

  const upgraded = new Database(file)
  expect(upgraded.getCards()).toMatchObject([{ title: 'Kept', doneAt: null, archivedAt: null }])
  upgraded.close()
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

test('a new list can get a project folder with empty notes, which are used at once', () => {
  const folder = (name: string) => join(root, 'main/Projects', name)
  board.addList('Without')
  expect(existsSync(folder('Without'))).toBe(false)

  board.addList(' Fresh ', true)
  expect(readFileSync(join(folder('Fresh'), 'MEMORY.md'), 'utf8')).toBe('')
  expect(board.getLists().at(-1)!.context).toMatchObject({ source: 'Projects/Fresh', folder: folder('Fresh') })
  expect(events).toContainEqual(expect.objectContaining({ type: 'projects', listNames: ['Fresh'] }))
})

test('creating a project folder keeps what is already there', () => {
  const notes = join(root, 'main/Projects/Old')
  mkdirSync(notes, { recursive: true })
  writeFileSync(join(notes, 'other.txt'), 'other')
  board.addList('old', true)
  expect(readdirSync(join(root, 'main/Projects'))).toEqual(['Old'])
  expect(readFileSync(join(notes, 'MEMORY.md'), 'utf8')).toBe('')

  writeFileSync(join(notes, 'MEMORY.md'), 'Kept')
  board.addList('Old', true)
  expect(readFileSync(join(notes, 'MEMORY.md'), 'utf8')).toBe('Kept')
  expect(readFileSync(join(notes, 'other.txt'), 'utf8')).toBe('other')
})

test('a list is not added when its project folder can not be created', async () => {
  const count = board.getLists().length
  for (const name of ['../Out', 'a/b', 'a\\b', '..', '.hidden', 'What?', 'End.']) {
    await refused('invalidFolderName', () => board.addList(name, true))
  }

  mkdirSync(join(root, 'main/Projects'), { recursive: true })
  writeFileSync(join(root, 'main/Projects/Taken'), 'file')
  vi.spyOn(console, 'error').mockImplementationOnce(() => {})
  await refused('folderNotCreated', () => board.addList('Taken', true))

  expect(board.getLists()).toHaveLength(count)
  expect(readFileSync(join(root, 'main/Projects/Taken'), 'utf8')).toBe('file')
  expect(existsSync(join(root, 'main/Out'))).toBe(false)
})

test('a reply continues the same session', async () => {
  const card = create('Task')
  await board.start(card.id, 'quick')
  await waitForEnd(card.id)

  await board.reply(card.id, 'And now?')
  await waitForEnd(card.id)

  expect(read('arguments.txt')).toContain('--resume conversation-1')
  expect(read('prompt.txt')).toBe('And now?\n\nRules.')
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
  const first = board.create(todo(), { title: 'First', description: '', folder: dirname(project) })
  const second = board.create(todo(), { title: 'Second', description: '', folder: project })

  await board.start(first.id, 'slow')

  await refused('folderBusy', () => board.start(second.id, 'slow2'))
})

test('the home folder is refused', async () => {
  for (const folder of ['~', '/', 'relative', '/no/such/folder']) {
    await refused('folderNotFound', () => board.create(todo(), { title: 'Task', description: '', folder }))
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
  const unread = { type: 'quota', provider: 'unmetered', windows: [], isFailed: true }
  await expect.poll(quotas).toEqual([unread])

  const card = create('Task')
  await board.start(card.id, 'metered')
  expect((await waitForEnd(card.id)).state).toBe('finished')
  const window = { name: 'five_hour', utilization: 0.25, readAt: expect.any(String) }
  const read = { type: 'quota', provider: 'metered', windows: [window], isFailed: false }
  await expect.poll(quotas).toEqual([unread, read])

  // What is still fresh is not read again, but is sent again for a window that was just loaded.
  events.length = 0
  await board.refreshQuotas()
  expect(quotas()).toContainEqual(read)
  expect(quotas()).toContainEqual(unread)
  expect(readFileSync(join(root, 'calls.txt'), 'utf8')).toBe('x\n')
})

test('a missing command is refused and can be tried again', async () => {
  const card = create('Task')

  await refused('commandNotFound', () => board.start(card.id, 'missing'))
  await board.start(card.id, 'quick')

  expect((await waitForEnd(card.id)).state).toBe('finished')
})

test('an orchestrator gives its tasks to agents, and its session ends with the last one', async () => {
  const { call, orchestrate, end, endTurn, getTasks } = useOrchestrator()
  const [a, b] = [createCode('A'), createCode('B')]
  await refused('noProjectFolder', () => board.orchestrate(board.create(second(), { title: 'X', description: '' }).id))

  await orchestrate(a.id, 'Hurry')
  expect(read('boss.prompt')).toMatch(/You are the orchestrator[^]*#\d+ \(new\):\n<task>\nTask: A\n\nHurry\n<\/task>[^]*Agents:[^]*- worker: worker[^]*New task: #\d+\.\n\nRules/)
  expect(read('boss.arguments')).toMatch(/--limited.*no-build/)
  await refused('cardWithOrchestrator', () => board.start(a.id, 'quick'))
  await refused('cardWithOrchestrator', () => board.move(a.id, second(), 0))
  await call('assign_task', { task: a.id, agent: 'worker', access: 'files', files: ['src/a'], instructions: 'Leave b alone' })
  await expect.poll(() => exists('A.arguments')).toBe(true)
  expect(read('A.arguments')).toContain('--limited --allowedTools Edit(/src/a) Edit(/src/a/**) --disallowedTools no-build')
  expect(read('A.arguments')).not.toContain('Unity')
  expect(read('A.prompt')).toMatch(/Task: A\n\nHurry\n\nFrom the orchestrator[^]*Leave b alone[^]*only change these files[^]*src\/a\./)
  expect(getTasks()).toMatchObject([{ cardId: a.id, state: 'running' }])
  await endTurn()

  // The second card reaches the same conversation while the first agent still works.
  await orchestrate(b.id)
  expect(read('boss.arguments')).toContain('--resume conversation-1')
  expect(read('boss.prompt')).toMatch(/"A": running, worker, may change: src\/a/)
  expect(read('boss.prompt')).not.toContain('You are the orchestrator')
  await call('assign_task', { task: b.id, agent: 'worker', access: 'files', files: ['src/b'] })
  await expect.poll(() => exists('B.arguments')).toBe(true)
  expect(runner.runningCount).toBe(3)
  await endTurn()

  await end('A')
  await expect.poll(() => read('boss.prompt')).toMatch(/Task #\d+ has ended \(done\)[^]*<answer>\ndone/)
  expect(read('boss.arguments')).toContain('no-build')
  await endTurn()
  await end('B')
  await expect.poll(() => read('boss.prompt')).toMatch(new RegExp(`Task #${b.id} has ended`))
  // Nobody works any more, so now it may build.
  await expect.poll(() => read('boss.arguments')).not.toContain('no-build')
  await endTurn()
  await expect.poll(() => board.orchestrator.describe()).toEqual([])

  const card = board.getCards().find((x) => x.orchestrates === todo())!
  expect(board.getSessions(card.id)).toHaveLength(1)
  await orchestrate(createCode('C').id)
  expect(board.getSessions(card.id)).toHaveLength(2)
})

test('tasks that change the same files run one after the other', async () => {
  const { call, end, endTurn, getTasks, getStates } = useOrchestrator()
  const [a, b, c, d] = ['A', 'B', 'C', 'D'].map(createCode)
  for (const card of [a, b, c, d]) {
    void board.orchestrate(card.id)
  }
  // The first start of all reads the PATH of the shell, which takes a while.
  await expect.poll(() => exists('boss.prompt'), { timeout: 5000 }).toBe(true)

  await call('assign_task', { task: a.id, agent: 'worker', access: 'files', files: ['src/a'] })
  expect(await call('assign_task', { task: b.id, agent: 'worker', access: 'project' })).toMatchObject({ result: { content: [{ text: expect.stringContaining(`waits for #${a.id}`) }] } })
  // Does not overtake the one before, although nobody changes its files right now.
  await call('assign_task', { task: c.id, agent: 'worker', access: 'files', files: ['src/c'] })
  await call('assign_task', { task: d.id, agent: 'worker', access: 'read' })
  expect(getStates()).toEqual(['running', 'waiting', 'waiting', 'running'])
  expect(getTasks().map((x) => x.waitsFor)).toEqual([[], [a.id], [b.id], []])
  await call('assign_task', { task: c.id, agent: 'worker', access: 'files', files: ['src/c'], after: [a.id] })
  expect(await call('assign_task', { task: b.id, agent: 'worker', access: 'project', after: [c.id] })).toMatchObject({ result: { isError: true } })
  await endTurn()

  await expect.poll(() => exists('A.prompt') && exists('D.prompt')).toBe(true)
  await end('A')
  await expect.poll(getStates).toEqual(['done', 'running', 'waiting', 'running'])
  // Alone with the project, so it gets what the settings open.
  await expect.poll(() => exists('B.arguments')).toBe(true)
  expect(read('B.arguments')).toMatch(/Unity/)
  expect(read('B.arguments')).not.toContain('--limited')

  // The user takes one back and stops another.
  await board.stop(c.id)
  expect(getTasks().map((x) => x.cardId)).toEqual([a.id, b.id, d.id])
  await board.stop(b.id)
  expect(getStates()).toEqual(['done', 'stopped', 'running'])
  expect(await call('assign_task', { task: b.id, agent: 'worker', access: 'read' })).toMatchObject({ result: { isError: true } })
})

test('a failed task holds the ones behind it until the orchestrator decides', async () => {
  const { call, orchestrate, end, endTurn, getStates } = useOrchestrator()
  const [a, b] = ['A', 'B'].map(createCode)
  await orchestrate(a.id)
  void board.orchestrate(b.id)
  await call('assign_task', { task: a.id, agent: 'worker', access: 'project' })
  await call('assign_task', { task: b.id, agent: 'worker', access: 'project' })
  await endTurn()

  writeFileSync(join(root, 'fail'), '')
  await end('A')
  await expect.poll(getStates).toEqual(['failed', 'waiting'])
  await expect.poll(() => exists('boss.prompt') && read('boss.prompt')).toContain('failed: broken')
  await call('assign_task', { task: a.id, agent: 'worker', access: 'project' })
  await expect.poll(getStates).toEqual(['running', 'waiting'])
  await endTurn()

  writeFileSync(join(root, 'fail'), '')
  await end('A')
  await expect.poll(() => read('boss.prompt')).toContain('failed: broken')
  expect(await call('assign_task', { task: a.id, agent: 'worker', access: 'project' })).toMatchObject({ result: { isError: true } })
  // Nothing goes on by itself now. The session stays open for the user.
  await endTurn()
  expect(getStates()).toEqual(['failed', 'waiting'])
  const boss = board.orchestrator.describe()[0]
  expect(boss.isBusy).toBe(false)

  await board.reply(boss.cardId, 'Go on without it')
  await expect.poll(() => read('boss.prompt')).toContain('\n\nGo on without it\n')
  await call('assign_task', { task: b.id, agent: 'worker', access: 'files', files: ['src'] })
  await expect.poll(getStates).toEqual(['failed', 'running'])
  await board.stop(boss.cardId)
  expect(board.orchestrator.describe()).toEqual([])
  expect(runner.runningCount).toBe(0)
})

test('paths outside the project and the tools of the orchestrator are refused', async () => {
  const { call, orchestrate } = useOrchestrator()
  const card = createCode('A')
  symlinkSync(root, join(root, 'projects/code/link'))
  await orchestrate(card.id)
  for (const file of ['../other', '.', 'src/*', 'link/data', 'a)b']) {
    expect(await call('assign_task', { task: card.id, agent: 'worker', access: 'files', files: [file] }), file).toMatchObject({ result: { isError: true } })
  }

  const access = tools.grant({ cardId: card.id, listId: todo(), isOrchestrator: false })
  expect(await callTool(access, 'tools/call', { name: 'assign_task', arguments: { task: card.id, agent: 'worker', access: 'read' } })).toHaveProperty('error')
  expect(JSON.stringify(await callTool(access, 'tools/list', {}))).not.toContain('assign_task')
  expect(runner.runningCount).toBe(1)
})

test('the settings of the orchestrator are kept per project', async () => {
  board.setOrchestrator(todo(), 'quick')
  board.setMaxAgents(5)
  board.setMaxAgents(99)
  expect(board.getSettings().orchestrator).toEqual({ maxAgents: 5, agents: { [todo()]: 'quick', [second()]: 'boss' } })
  await refused('unknownAgent', () => board.setOrchestrator(todo(), 'nobody'))

  board.addList('Third')
  const third = board.getLists()[2].id
  expect(events.findLast((x) => x.type === 'settings')?.settings.orchestrator?.agents[third]).toBe('boss')
})

test('every start uses the effort chosen for its model', async () => {
  expect(board.getSettings().efforts).toEqual({ quick: 'medium', boss: 'medium', worker: 'medium', gemini: 'high' })
  await refused('unknownAgent', () => board.setEffort('nobody', 'low'))

  // Unsupported values and broken files fall back to what the model supports.
  board.setEffort('gemini', 'max')
  expect(board.getSettings().efforts.gemini).toBe('high')
  for (const text of ['{', '[]', 'null', '{"gemini":"max","quick":1}']) {
    writeFileSync(join(root, 'data/efforts.json'), text)
    expect(board.getSettings().efforts).toEqual({ quick: 'medium', boss: 'medium', worker: 'medium', gemini: 'high' })
  }

  // Card start, follow-up message and new session for both providers.
  const card = create('Claude task')
  await board.start(card.id, 'quick')
  await waitForEnd(card.id)
  expect(read('arguments.txt')).toContain('--model test --effort medium')

  board.setEffort('quick', 'max')
  expect(events.findLast((x) => x.type === 'settings')?.settings.efforts?.quick).toBe('max')
  await board.reply(card.id, 'Think harder')
  await waitForEnd(card.id)
  expect(read('arguments.txt')).toContain('--model test --effort max')
  expect(read('arguments.txt')).toContain('--resume conversation-1')

  const sessionCard = await board.startNew({ agentId: 'gemini', prompt: 'Gemini task', folder: null })
  await waitForEnd(sessionCard)
  expect(read('arguments.txt')).toContain('--model gemini-4-carbon-high')

  board.setEffort('gemini', 'low')
  await board.reply(sessionCard, 'Faster now')
  await waitForEnd(sessionCard)
  expect(read('arguments.txt')).toContain('--model gemini-4-carbon-low')
  expect(read('arguments.txt')).toContain('--conversation ag-1')

  // Orchestrator and its sub-agents.
  board.setEffort('boss', 'high')
  board.setEffort('worker', 'xhigh')
  const { call, orchestrate, end, endTurn } = useOrchestrator()
  const task = createCode('A')
  await orchestrate(task.id)
  expect(read('boss.arguments')).toContain('--model test --effort high')

  await call('assign_task', { task: task.id, agent: 'worker', access: 'project' })
  await expect.poll(() => exists('A.arguments')).toBe(true)
  expect(read('A.arguments')).toContain('--model test --effort xhigh')
  await endTurn()

  board.setEffort('worker', 'low')
  await end('A')
  await expect.poll(() => read('boss.prompt')).toContain(`Task #${task.id} has ended`)
  await call('continue_task', { task: task.id, message: 'Check Task: A again' })
  await endTurn()
  await expect.poll(() => read('A.arguments')).toContain('--model test --effort low')
  await end('A')
  await expect.poll(() => read('boss.prompt')).toContain(`Task #${task.id} has ended`)
  await endTurn()
})

test('an orchestrator chooses the effort of a task up to the one of the settings', async () => {
  const { call, orchestrate, end, endTurn, getStates } = useOrchestrator()
  const [a, b] = ['A', 'B'].map(createCode)
  await orchestrate(a.id)
  expect(read('boss.prompt')).toMatch(/- worker: worker \(worker\)\. +Effort: low, medium\.\n/)
  expect(read('boss.prompt')).toMatch(/- gemini: gemini \(gemini\)\. +Effort: low, medium, high\. Needs a reason\./)
  void board.orchestrate(b.id)

  await call('assign_task', { task: a.id, agent: 'worker', access: 'files', files: ['src/a'], effort: 'low' })
  await expect.poll(() => exists('A.arguments')).toBe(true)
  expect(read('A.arguments')).toContain('--effort low')

  // More than the settings open, and more than the model knows.
  for (const effort of ['xhigh', 'max']) {
    expect(await call('assign_task', { task: b.id, agent: 'worker', access: 'files', files: ['src/a'], effort }))
      .toMatchObject({ result: { content: [{ text: expect.stringContaining(`"${effort}" is not open for it, so "medium" is used`) }] } })
  }
  await endTurn()
  await end('A')
  await expect.poll(() => exists('B.arguments')).toBe(true)
  expect(read('B.arguments')).toContain('--effort medium')
  await expect.poll(() => read('boss.prompt')).toContain(`Task #${a.id} has ended`)

  // Kept for the next message of the orchestrator, although the settings changed.
  board.setEffort('worker', 'high')
  await call('continue_task', { task: a.id, message: 'Check Task: A again' })
  await end('B')
  await expect.poll(() => read('A.arguments')).toContain('--resume')
  expect(read('A.arguments')).toContain('--effort low')
  await end('A')
  await expect.poll(getStates).toEqual(['done', 'done'])
  await endTurn()
  await expect.poll(() => read('boss.prompt')).toContain(`Task #${a.id} has ended`)
  await endTurn()
  await expect.poll(() => board.orchestrator.describe()).toEqual([])

  // Also for the user, after the orchestrator is gone.
  writeFileSync(join(root, 'A.end'), '')
  await board.reply(a.id, 'Once more, Task: A')
  await waitForEnd(a.id)
  expect(read('A.arguments')).toContain('--effort low')
})

test('an agent that needs a reason is only taken with one', async () => {
  const { call, orchestrate, getStates } = useOrchestrator()
  const card = createCode('A')
  await orchestrate(card.id)
  expect(await call('assign_task', { task: card.id, agent: 'gemini', access: 'read', reason: ' ' }))
    .toMatchObject({ result: { isError: true, content: [{ text: expect.stringContaining('needs a reason') }] } })
  expect(getStates()).toEqual(['new'])
  await call('assign_task', { task: card.id, agent: 'gemini', access: 'read', reason: 'A light agent failed' })
  await expect.poll(getStates).toEqual(['done'])
})

test('no agent is started when its provider is nearly out of quota', async () => {
  const { call, orchestrate, end, endTurn, getStates } = useOrchestrator()
  const [a, b, c] = ['A', 'B', 'C'].map(createCode)
  await orchestrate(a.id)
  void board.orchestrate(b.id)
  await call('assign_task', { task: a.id, agent: 'worker', access: 'project' })
  await call('assign_task', { task: b.id, agent: 'metered', access: 'project' })
  await endTurn()
  expect(getStates()).toEqual(['running', 'waiting'])

  // Another agent of the same provider uses the rest up while the task waits.
  writeFileSync(join(root, 'low'), '')
  // A card of a list without a folder, so it does not need the project.
  await board.start(board.create(second(), { title: 'Elsewhere', description: '' }).id, 'metered')
  await expect.poll(() => runner.getFullestWindow('metered')?.utilization).toBeCloseTo(0.95)

  await end('A')
  await expect.poll(getStates).toEqual(['done', 'failed'])
  await expect.poll(() => read('boss.prompt'))
    .toContain(`Task #${b.id} was not started: metered has only 5% of its five_hour quota left, less than 10%.`)
  expect(board.getSessions(b.id)).toEqual([])

  // The same provider again is refused, so this does not go round in circles.
  expect(await call('assign_task', { task: b.id, agent: 'metered', access: 'project' })).toMatchObject({ result: { isError: true } })
  expect(getStates()).toEqual(['done', 'failed'])

  // A quota that can not be read holds nothing back.
  await endTurn()
  await orchestrate(c.id)
  await call('assign_task', { task: c.id, agent: 'unmetered', access: 'read' })
  await expect.poll(getStates).toEqual(['done', 'failed', 'done'])
})

test('commit and push can be set per project without leaking across projects or broken files', async () => {
  const shared = join(root, 'projects/shared')
  mkdirSync(shared, { recursive: true })
  const readRules = (file = 'arguments.txt') => (read(file).match(/\b(open|no)-(delete|commit|push)\b/g) ?? []).sort()
  const runCard = async (cardId: number, agent = 'quick') => {
    await board.start(cardId, agent)
    await waitForEnd(cardId)
    return readRules()
  }
  const replyCard = async (cardId: number) => {
    await board.reply(cardId, 'Continue')
    await waitForEnd(cardId)
    return readRules()
  }

  expect(board.getSettings().projectPermissions).toEqual({
    [todo()]: { commit: 'inherit', push: 'inherit' },
    [second()]: { commit: 'inherit', push: 'inherit' }
  })
  await refused('unknownList', () => board.setProjectPermission(999, 'commit', 'open'))

  // Two projects sharing the same code folder and a session without a project stay independent.
  const firstCard = board.create(todo(), { title: 'First', description: '', folder: shared })
  const secondCard = board.create(second(), { title: 'Second', description: '', folder: shared })
  board.setProjectPermission(todo(), 'commit', 'open')
  board.setProjectPermission(second(), 'push', 'blocked')
  board.setPermission('push', true)
  board.setPermission('deleteFiles', true)
  expect(events.findLast((x) => x.type === 'settings')?.settings.projectPermissions?.[todo()]).toEqual({ commit: 'open', push: 'inherit' })

  expect(await runCard(firstCard.id, 'quick')).toEqual(['open-commit', 'open-delete', 'open-push'])
  expect(await runCard(firstCard.id, 'gemini')).toEqual(['open-commit', 'open-delete', 'open-push'])
  expect(await runCard(secondCard.id, 'quick')).toEqual(['no-commit', 'no-push', 'open-delete'])
  expect(await runCard(secondCard.id, 'gemini')).toEqual(['no-commit', 'no-push', 'open-delete'])

  const standalone = await board.startNew({ agentId: 'quick', prompt: 'No project', folder: shared })
  await waitForEnd(standalone)
  expect(readRules()).toEqual(['no-commit', 'open-delete', 'open-push'])

  // Follow-up messages pick up updated project permissions for both providers, and moving a card switches its project.
  board.setPermission('commit', true)
  board.setProjectPermission(todo(), 'commit', 'blocked')
  board.setProjectPermission(todo(), 'push', 'blocked')
  expect(await replyCard(firstCard.id)).toEqual(['no-commit', 'no-push', 'open-delete'])

  const geminiCard = board.create(todo(), { title: 'Gemini code', description: '', folder: shared })
  expect(await runCard(geminiCard.id, 'gemini')).toEqual(['no-commit', 'no-push', 'open-delete'])
  board.setProjectPermission(todo(), 'push', 'open')
  expect(await replyCard(geminiCard.id)).toEqual(['no-commit', 'open-delete', 'open-push'])

  board.setProjectPermission(todo(), 'commit', 'inherit')
  expect(await replyCard(firstCard.id)).toEqual(['open-commit', 'open-delete', 'open-push'])
  board.move(firstCard.id, second(), 0)
  board.setProjectPermission(second(), 'commit', 'blocked')
  expect(await replyCard(firstCard.id)).toEqual(['no-commit', 'no-push', 'open-delete'])

  // Renaming or deleting a list never lets another or new list inherit its settings.
  board.addList('Temp')
  const tempId = board.getLists().find((x) => x.name === 'Temp')!.id
  board.setProjectPermission(tempId, 'commit', 'open')
  board.setProjectPermission(tempId, 'push', 'open')
  board.setPermission('deleteFiles', false)
  board.setPermission('commit', false)
  board.setPermission('push', false)

  board.renameList(tempId, 'Renamed')
  board.addList('Temp')
  const newSameName = board.getLists().find((x) => x.name === 'Temp')!.id
  expect(board.getSettings().projectPermissions[tempId]).toEqual({ commit: 'open', push: 'open' })
  expect(board.getSettings().projectPermissions[newSameName]).toEqual({ commit: 'inherit', push: 'inherit' })

  board.removeList(tempId)
  expect(board.getSettings().projectPermissions[tempId]).toBeUndefined()
  board.addList('Renamed')
  const recreated = board.getLists().find((x) => x.name === 'Renamed')!.id
  expect(board.getSettings().projectPermissions[recreated]).toEqual({ commit: 'inherit', push: 'inherit' })
  const recreatedCard = board.create(recreated, { title: 'Fresh', description: '', folder: shared })
  expect(await runCard(recreatedCard.id)).toEqual(['no-commit', 'no-delete', 'no-push'])

  // Even a stale id left in permissions.json is cleared when a new list gets that id.
  const nextId = recreated + 1
  writeFileSync(join(root, 'data/permissions.json'), JSON.stringify({
    deleteFiles: false, commit: false, push: false, projects: { [nextId]: { commit: 'open', push: 'open' } }
  }))
  board.addList('Clean')
  const cleanId = board.getLists().find((x) => x.name === 'Clean')!.id
  expect(cleanId).toBe(nextId)
  expect(board.getSettings().projectPermissions[cleanId]).toEqual({ commit: 'inherit', push: 'inherit' })

  // Broken project settings never open more than general, and a broken general file stays blocked even with project overrides.
  writeFileSync(join(root, 'data/permissions.json'), JSON.stringify({
    deleteFiles: false, commit: true, push: false,
    projects: { [recreated]: { commit: 'yes', push: true, deleteFiles: 'open' } }
  }))
  expect(await runCard(recreatedCard.id)).toEqual(['no-delete', 'no-push', 'open-commit'])

  for (const text of [
    '{', '[]', 'null',
    JSON.stringify({ commit: 1, push: false, projects: { [recreated]: { commit: 'open', push: 'open' } } }),
    JSON.stringify({ commit: false, push: 'yes', projects: { [recreated]: { commit: 'open', push: 'open' } } })
  ]) {
    writeFileSync(join(root, 'data/permissions.json'), text)
    expect(await runCard(recreatedCard.id)).toEqual(['no-commit', 'no-delete', 'no-push'])
  }
})

test('orchestrator tasks only get project commit and push with full project access', async () => {
  board.setPermission('commit', false)
  board.setPermission('push', false)
  board.setProjectPermission(todo(), 'commit', 'open')
  board.setProjectPermission(todo(), 'push', 'open')

  const { call, orchestrate, end, endTurn } = useOrchestrator()
  const [a, b, c] = ['A', 'B', 'C'].map(createCode)
  await orchestrate(a.id)
  void board.orchestrate(b.id)
  void board.orchestrate(c.id)

  // The orchestrator itself never gets commit or push.
  expect(read('boss.arguments').match(/\b(open|no)-(delete|commit|push)\b/g)).toEqual(['no-delete', 'no-commit', 'no-push'])

  await call('assign_task', { task: a.id, agent: 'worker', access: 'read' })
  await call('assign_task', { task: b.id, agent: 'worker', access: 'files', files: ['src'] })
  await call('assign_task', { task: c.id, agent: 'worker', access: 'project' })
  await endTurn()

  await expect.poll(() => exists('A.arguments') && exists('B.arguments')).toBe(true)
  expect(read('A.arguments').match(/\b(open|no)-(delete|commit|push)\b/g)).toEqual(['no-delete', 'no-commit', 'no-push'])
  expect(read('B.arguments').match(/\b(open|no)-(delete|commit|push)\b/g)).toEqual(['no-delete', 'no-commit', 'no-push'])

  await end('A')
  await expect.poll(() => read('boss.prompt')).toContain(`Task #${a.id} has ended`)
  await endTurn()

  await end('B')
  await expect.poll(() => read('boss.prompt')).toContain(`Task #${b.id} has ended`)
  await expect.poll(() => exists('C.arguments')).toBe(true)
  expect(read('C.arguments').match(/\b(open|no)-(delete|commit|push)\b/g)).toEqual(['no-delete', 'open-commit', 'open-push'])
  await endTurn()

  board.setProjectPermission(todo(), 'push', 'blocked')
  await end('C')
  await expect.poll(() => read('boss.prompt')).toContain(`Task #${c.id} has ended`)
  await call('continue_task', { task: c.id, message: 'Check Task: C again' })
  await endTurn()
  await expect.poll(() => read('C.arguments').match(/\b(open|no)-(delete|commit|push)\b/g)).toEqual(['no-delete', 'open-commit', 'no-push'])

  await end('C')
  await expect.poll(() => read('boss.prompt')).toContain(`Task #${c.id} has ended`)
  // Even in the final build turn, the orchestrator itself cannot commit or push.
  expect(read('boss.arguments').match(/\b(open|no)-(delete|commit|push)\b/g)).toEqual(['no-delete', 'no-commit', 'no-push'])
  await endTurn()
})

test('a list color is saved, survives a restart, and can be cleared', async () => {
  expect(board.getLists().map((x) => x.color)).toEqual([null, null])

  board.setListColor(todo(), 'teal')
  expect(board.getLists().map((x) => x.color)).toEqual(['teal', null])
  expect(events.findLast((x) => x.type === 'lists')).toMatchObject({ lists: [{ id: todo(), color: 'teal' }, { id: second(), color: null }] })

  // A new Database instance reads the saved color back.
  const reopened = new Database(join(root, 'data/board.db'))
  expect(reopened.getLists().map((x) => x.color)).toEqual(['teal', null])
  reopened.close()

  board.setListColor(todo(), null)
  expect(board.getLists().map((x) => x.color)).toEqual([null, null])

  // An unknown color falls back to no color.
  board.setListColor(todo(), 'neon' as never)
  expect(board.getLists()[0].color).toBeNull()

  await refused('unknownList', () => board.setListColor(999, 'blue'))
})

test('upgrading a version 10 database adds list color without losing lists', () => {
  const file = join(root, 'v10.db')
  const old = new DatabaseSync(file)
  old.exec(`
    CREATE TABLE lists (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, position INTEGER NOT NULL) STRICT;
    INSERT INTO lists VALUES (1, 'Universal', 0), (2, 'TowerDefense', 1);
    PRAGMA user_version = 10;
  `)
  old.close()

  const upgraded = new Database(file)
  expect(upgraded.getLists()).toEqual([
    { id: 1, name: 'Universal', color: null },
    { id: 2, name: 'TowerDefense', color: null }
  ])
  upgraded.setListColor(1, 'amber')
  expect(upgraded.getLists()[0].color).toBe('amber')
  upgraded.close()
})

test('appearance settings are saved, survive a restart, and ignore broken files', () => {
  expect(board.getSettings().appearance).toEqual({ theme: 'system', accent: 'indigo' })

  board.setAppearance({ theme: 'dark' })
  expect(board.getSettings().appearance).toEqual({ theme: 'dark', accent: 'indigo' })

  board.setAppearance({ accent: 'rose' })
  expect(board.getSettings().appearance).toEqual({ theme: 'dark', accent: 'rose' })
  expect(events.findLast((x) => x.type === 'settings')).toMatchObject({
    settings: { appearance: { theme: 'dark', accent: 'rose' } }
  })

  // A new store reads the saved appearance back.
  const store = new AppearanceStore(join(root, 'data/appearance.json'))
  expect(store.read()).toEqual({ theme: 'dark', accent: 'rose' })

  // Invalid values leave the valid ones alone.
  board.setAppearance({ theme: 'sepia' as never, accent: 'green' })
  expect(board.getSettings().appearance).toEqual({ theme: 'dark', accent: 'green' })

  // Resetting to defaults works and persists.
  board.setAppearance({ theme: 'system', accent: 'indigo' })
  expect(store.read()).toEqual({ theme: 'system', accent: 'indigo' })

  // A corrupted file falls back to defaults.
  writeFileSync(join(root, 'data/appearance.json'), '{broken')
  expect(board.getSettings().appearance).toEqual({ theme: 'system', accent: 'indigo' })
})

// A project with code whose orchestrator is played by the test.
function useOrchestrator() {
  mkdirSync(join(root, 'projects/code/src'), { recursive: true })
  writeNotes('Projects/Demo/MEMORY.md', `Proje klasörü: \`${root}/projects/code\``)
  writeConnections({ mcpServers: { Unity: UNITY }, projects: { Demo: { mcpServers: ['Unity'] } } })
  const access = tools.grant({ cardId: 0, listId: todo(), isOrchestrator: true })
  const getTasks = () => board.orchestrator.describe()[0]?.tasks ?? []
  const getTurns = () => (exists('boss.turns') ? read('boss.turns').length : 0)
  return {
    getTasks,
    getStates: () => getTasks().map((x) => x.state),
    call: (name: string, input: object) => callTool(access, 'tools/call', { name, arguments: input }),
    // Returns when the orchestrator has read about the card.
    orchestrate: async (cardId: number, note?: string) => {
      const turns = getTurns()
      await board.orchestrate(cardId, note)
      await expect.poll(getTurns, { timeout: 5000 }).toBeGreaterThan(turns)
    },
    end: async (name: string) => {
      writeFileSync(join(root, `${name}.end`), '')
      await expect.poll(() => exists(`${name}.end`)).toBe(false)
    },
    endTurn: async () => {
      const count = () => events.filter((x) => x.type === 'session' && x.session.agentId === 'boss' && x.session.state === 'finished').length
      const before = count()
      writeFileSync(join(root, 'boss.end'), '')
      await expect.poll(count).toBeGreaterThan(before)
    }
  }
}

function createCode(title: string): CardView {
  return board.create(todo(), { title, description: '' })
}

function second(): number {
  return board.getLists()[1].id
}

function exists(name: string): boolean {
  return existsSync(join(root, name))
}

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
