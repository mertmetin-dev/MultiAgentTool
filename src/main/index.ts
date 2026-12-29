import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron'
import type {
  AppearanceSettings, BoardApi, BoardEvent, BoardSnapshot, CardInput, Effort, GitPermission, ListColor, PermissionChoice, Permissions,
  Result, SessionInput
} from '../shared/types'
import { antigravityProvider } from './agents/antigravity'
import { claudeProvider } from './agents/claude'
import { type AgentOptions, loadAgentOptions } from './agents/options'
import { AgentRunner } from './board/agentRunner'
import { AppearanceStore } from './board/appearanceStore'
import { AppFolders } from './board/appFolders'
import { BoardError } from './board/boardError'
import { BoardService } from './board/boardService'
import { BoardTools } from './board/boardTools'
import { getSearchPath } from './board/commandLocator'
import { Connections } from './board/connections'
import { Database } from './board/database'
import { EffortStore } from './board/effortStore'
import { OrchestratorStore } from './board/orchestratorStore'
import { PermissionStore } from './board/permissions'
import { ProjectContexts } from './board/projectContexts'
import { openWhenEnded, Updater } from './updater'

// Set while building, see electron.vite.config.mts.
declare const __SOURCE_FOLDER__: string

const STOP_TIMEOUT = 5000

let window: BrowserWindow | null = null

// Lets a test run use its own data instead of the user's board.
if (process.env.MULTIAGENTTOOL_DATA) {
  app.setPath('userData', process.env.MULTIAGENTTOOL_DATA)
}

// A second instance would mark the agents of the first one as stopped.
if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    window?.restore()
    window?.focus()
  })
  void app.whenReady().then(start)
} else {
  app.quit()
}

async function start(): Promise<void> {
  try {
    const folders = new AppFolders(app.getPath('userData'))
    const options = loadAgentOptions(folders.data)
    const db = new Database(folders.database)
    const connections = new Connections(folders.connections, folders.knownTools)
    const tools = new BoardTools({
      getLists: () => board.getLists(),
      create: (listId, input) => board.create(listId, input),
      proposeDecision: (cardId, listId, text) => board.proposeDecision(cardId, listId, text),
      getServers: () => connections.getServers(),
      proposeConnection: (...proposal) => board.proposeConnection(...proposal),
      requestPermission: (...request) => board.requestPermission(...request),
      orchestrator: {
        describeTools: () => board.orchestrator.describeTools(),
        callTool: (...call) => board.orchestrator.callTool(...call)
      }
    })
    const runner = new AgentRunner(
      db, options, { claude: claudeProvider, antigravity: antigravityProvider }, folders, tools, connections, publish)
    const contexts = new ProjectContexts(options)
    const appearance = new AppearanceStore(folders.appearance)
    const board = new BoardService(
      db, runner, options, contexts, connections, new PermissionStore(folders.permissions),
      new OrchestratorStore(folders.orchestrator, options), new EffortStore(folders.efforts, options), appearance, publish)

    nativeTheme.themeSource = appearance.read().theme
    await tools.open()
    const updater = new Updater({
      source: __SOURCE_FOLDER__,
      isSupported: app.isPackaged && process.platform === 'darwin',
      execPath: process.execPath,
      applications: '/Applications',
      arch: process.arch,
      isBusy: () => runner.runningCount > 0 || board.orchestrator.describe().length > 0,
      block: (isBlocked) => {
        runner.isBlocked = isBlocked
      },
      trash: (path) => shell.trashItem(path),
      restart: (path) => {
        openWhenEnded(path)
        app.quit()
      },
      publish: (update) => publish({ type: 'update', update })
    })
    app.on('will-quit', () => updater.stop())
    registerApi(board, options, contexts, updater)
    // The notes and the settings may have been changed in another program.
    app.on('browser-window-focus', () => {
      nativeTheme.themeSource = appearance.read().theme
      board.publishLists()
      board.publishProjects()
      board.publishSettings()
    })
    stopAgentsOnQuit(runner)
  } catch (error) {
    dialog.showErrorBox('MultiAgentTool', error instanceof Error ? error.message : String(error))
    app.exit(1)
    return
  }

  // Reads the PATH ahead of time, so the first card starts without a delay.
  void getSearchPath()
  createWindow()
}

function publish(event: BoardEvent): void {
  if (window && !window.isDestroyed()) {
    window.webContents.send('event', event)
  }
}

function createWindow(): void {
  window = new BrowserWindow({
    title: 'MultiAgentTool',
    width: 1320,
    height: 840,
    minWidth: 820,
    minHeight: 520,
    show: false,
    autoHideMenuBar: true,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: true }
  })
  window.once('ready-to-show', () => window?.show())

  // The window only ever shows the board. Links open in the user's browser.
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (['http:', 'https:'].includes(new URL(url).protocol)) {
      void shell.openExternal(url)
    }

    return { action: 'deny' }
  })
  window.webContents.session.setPermissionRequestHandler((_, __, answer) => answer(false))

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function registerApi(board: BoardService, options: AgentOptions, contexts: ProjectContexts, updater: Updater): void {
  handle('installUpdate', () => updater.install())
  handle('load', (): BoardSnapshot => ({
    update: updater.getState(),
    lists: board.getLists(),
    agents: options.list.map(({ id, name, provider, efforts }) => ({
      id, name, provider: options.providers[provider].name, color: options.providers[provider].color, efforts
    })),
    projects: board.getProjects(),
    listNames: contexts.getProjects(),
    cards: board.getCards(),
    orchestrations: board.orchestrator.describe(),
    settings: board.getSettings()
  }))
  handle('getSessions', (cardId: number) => board.getSessions(cardId))
  handle('addList', (name: string, createFolder: boolean) => board.addList(name, createFolder))
  handle('renameList', (listId: number, name: string) => board.renameList(listId, name))
  handle('setListColor', (listId: number, color: ListColor | null) => board.setListColor(listId, color))
  handle('moveList', (listId: number, index: number) => board.moveList(listId, index))
  handle('removeList', (listId: number) => board.removeList(listId))
  handle('create', (listId: number, title: string) => void board.create(listId, { title, description: '' }))
  handle('update', (cardId: number, input: CardInput) => board.update(cardId, input))
  handle('remove', (cardId: number) => board.remove(cardId))
  handle('move', (cardId: number, listId: number, index: number) => board.move(cardId, listId, index))
  handle('setDone', (cardId: number, isDone: boolean) => board.setDone(cardId, isDone))
  handle('setArchived', (cardId: number, isArchived: boolean) => board.setArchived(cardId, isArchived))
  handle('archiveDone', (listId: number) => board.archiveDone(listId))
  handle('start', (cardId: number, agentId: string, note: string) => board.start(cardId, agentId, note))
  handle('orchestrate', (cardId: number, note: string) => board.orchestrate(cardId, note))
  handle('startNew', (input: SessionInput) => board.startNew(input))
  handle('reply', (cardId: number, text: string) => board.reply(cardId, text))
  handle('stop', (cardId: number) => board.stop(cardId))
  handle('decide', (decisionId: number, isApproved: boolean) => board.decide(decisionId, isApproved))
  handle('setAppearance', (change: Partial<AppearanceSettings>) => {
    nativeTheme.themeSource = board.setAppearance(change).theme
  })
  handle('setPermission', (name: keyof Permissions, isOpen: boolean) => board.setPermission(name, isOpen))
  handle('setProjectPermission', (listId: number, name: GitPermission, choice: PermissionChoice) =>
    board.setProjectPermission(listId, name, choice))
  handle('setEffort', (agentId: string, effort: Effort) => board.setEffort(agentId, effort))
  handle('setTool', (server: string, tool: string, isOpen: boolean) => board.setTool(server, tool, isOpen))
  handle('refreshQuotas', () => board.refreshQuotas())
  handle('setOrchestrator',(listId: number, agentId: string) => board.setOrchestrator(listId, agentId))
  handle('setMaxAgents', (count: number) => board.setMaxAgents(count))
  handle('pickFolder', async () => {
    const result = await dialog.showOpenDialog(window!, { properties: ['openDirectory', 'createDirectory'] })
    return result.filePaths[0] ?? null
  })
}

function handle<Arguments extends never[], Value>(
  name: keyof BoardApi, action: (...values: Arguments) => Value | Promise<Value>
): void {
  ipcMain.handle(name, async (_, ...values): Promise<Result<Value>> => {
    try {
      return { ok: true, value: await action(...(values as Arguments)) }
    } catch (error) {
      if (error instanceof BoardError) {
        return { ok: false, code: error.code, message: error.message }
      }

      console.error(`${name} failed`, error)
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  })
}

function stopAgentsOnQuit(runner: AgentRunner): void {
  let stopping = false

  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', (event) => {
    if (runner.runningCount === 0) {
      return
    }

    event.preventDefault()
    if (!stopping) {
      stopping = true
      const timeout = new Promise((done) => setTimeout(done, STOP_TIMEOUT))
      void Promise.race([runner.stopAll(), timeout]).finally(() => app.exit())
    }
  })
}
