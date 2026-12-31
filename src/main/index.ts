import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, shell } from 'electron'
import type { BoardEvent } from '../shared/types'
import { antigravityProvider } from './agents/antigravity'
import { claudeProvider } from './agents/claude'
import { type AgentOptions, loadAgentOptions } from './agents/options'
import { EventPublisher, type Operation, type Operations, type RemoteBoard, runOperation, runRemoteOperation } from './api'
import { AgentRunner } from './board/agentRunner'
import { AppearanceStore } from './board/appearanceStore'
import { AppFolders } from './board/appFolders'
import { ALLOWED_ATTACHMENT_EXTENSIONS, AttachmentStore } from './board/attachments'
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
import { advertise } from './remote/advertiser'
import { RemoteServer } from './remote/remoteServer'
import { RemoteStore } from './remote/remoteStore'
import { openWhenEnded, Updater } from './updater'

// Set while building, see electron.vite.config.mts.
declare const __SOURCE_FOLDER__: string

const STOP_TIMEOUT = 5000

let window: BrowserWindow | null = null

const events = new EventPublisher()
events.subscribe(sendToWindow)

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
      db, options, { claude: claudeProvider, antigravity: antigravityProvider }, folders, tools, connections, events.publish)
    const contexts = new ProjectContexts(options)
    const appearance = new AppearanceStore(folders.appearance)
    const attachments = new AttachmentStore(folders)
    const remoteStore = new RemoteStore(folders.remote)
    const board = new BoardService(
      db, runner, options, contexts, connections, new PermissionStore(folders.permissions),
      new OrchestratorStore(folders.orchestrator, options), new EffortStore(folders.efforts, options), appearance, attachments, events.publish,
      () => remoteStore.data.allowsBuilds)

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
      publish: (update) => events.publish({ type: 'update', update })
    })
    app.on('will-quit', () => updater.stop())
    const remoteBoard: RemoteBoard = {
      getApproval: (id) => board.getRemoteApproval(id),
      isRemoteCard: (cardId) => board.isRemoteCard(cardId),
      canStart: (cardId) => board.canStartRemotely(cardId),
      canAllowAlways: (decisionId) => board.getRemoteApproval(decisionId) === 'listRequest'
    }
    const remote = new RemoteServer({
      store: remoteStore,
      run: (name, values) => runRemoteOperation(remoteOperations, remoteBoard, name, values),
      scope: remoteBoard,
      subscribe: (receiver) => events.subscribe(receiver),
      publish: (state) => events.publish({ type: 'remote', remote: state }),
      advertise
    })
    const operations = createOperations(board, options, contexts, updater, remote)
    // What the phone asks for is marked, which limits what its agents may run.
    const remoteOperations: Operations = {
      ...operations,
      start: (cardId, agentId, note) => board.start(cardId, agentId, note, true),
      handoff: (cardId, agentId, note) => board.handoff(cardId, agentId, note, true),
      orchestrate: (cardId, note) => board.orchestrate(cardId, note, true),
      startInList: (listId, agentId, prompt) => board.startInList(listId, agentId, prompt, true),
      reply: (cardId, text) => board.reply(cardId, text, true)
    }
    registerApi(operations)
    // Does nothing unless the user turned it on. A failure is shown in the settings.
    void remote.open()
    // Before the agents are stopped, so the phone does not start another one meanwhile.
    app.on('before-quit', () => void remote.close())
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

function sendToWindow(event: BoardEvent): void {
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

function createOperations(
  board: BoardService, options: AgentOptions, contexts: ProjectContexts, updater: Updater, remote: RemoteServer
): Operations {
  return {
    installUpdate: () => updater.install(),
    setRemoteEnabled: (isEnabled) => remote.setEnabled(isEnabled),
    setRemoteBuilds: (isAllowed) => remote.setBuilds(isAllowed),
    trustNetwork: (id) => remote.trustNetwork(id),
    distrustNetwork: (id) => remote.distrustNetwork(id),
    openPairing: () => remote.openPairing(),
    closePairing: () => remote.closePairing(),
    unpair: () => remote.unpair(),
    load: () => ({
      update: updater.getState(),
      remote: remote.getState(),
      lists: board.getLists(),
      agents: options.list.map(({ id, name, provider, efforts, quotaGroup }) => ({
        id, name, provider: options.providers[provider].name, color: options.providers[provider].color, efforts, quotaGroup
      })),
      projects: board.getProjects(),
      listNames: contexts.getProjects(),
      cards: board.getCards(),
      orchestrations: board.orchestrator.describe(),
      settings: board.getSettings()
    }),
    getSessions: (cardId) => board.getSessions(cardId),
    addList: (name, createFolder) => board.addList(name, createFolder),
    renameList: (listId, name) => board.renameList(listId, name),
    setListColor: (listId, color) => board.setListColor(listId, color),
    setListHidden: (listId, isHidden) => board.setListHidden(listId, isHidden),
    moveList: (listId, index) => board.moveList(listId, index),
    removeList: (listId) => board.removeList(listId),
    create: (listId, title) => void board.create(listId, { title, description: '' }),
    update: (cardId, input) => board.update(cardId, input),
    editText: (cardId, title, description) => board.editText(cardId, title, description),
    remove: (cardId) => board.remove(cardId),
    removeSession: (sessionId) => board.removeSession(sessionId),
    move: (cardId, listId, index) => board.move(cardId, listId, index),
    setDone: (cardId, isDone) => board.setDone(cardId, isDone),
    setArchived: (cardId, isArchived) => board.setArchived(cardId, isArchived),
    archiveDone: (listId) => board.archiveDone(listId),
    start: (cardId, agentId, note) => board.start(cardId, agentId, note),
    handoff: (cardId, agentId, note) => board.handoff(cardId, agentId, note),
    orchestrate: (cardId, note) => board.orchestrate(cardId, note),
    startNew: (input) => board.startNew(input),
    startInList: (listId, agentId, prompt) => board.startInList(listId, agentId, prompt),
    reply: (cardId, text) => board.reply(cardId, text, false),
    stop: (cardId) => board.stop(cardId),
    decide: (decisionId, isApproved) => board.decide(decisionId, isApproved),
    allowAlways: (decisionId) => board.allowAlways(decisionId),
    removeAlways: (listId, permission) => board.removeAlways(listId, permission),
    setAppearance: (change) => {
      nativeTheme.themeSource = board.setAppearance(change).theme
    },
    setPermission: (name, isOpen) => board.setPermission(name, isOpen),
    setProjectPermission: (listId, name, choice) => board.setProjectPermission(listId, name, choice),
    setEffort: (agentId, effort) => board.setEffort(agentId, effort),
    setTool: (server, tool, isOpen) => board.setTool(server, tool, isOpen),
    refreshQuotas: () => board.refreshQuotas(),
    getSkills: () => board.getSkills(),
    setOrchestrator: (listId, agentId) => board.setOrchestrator(listId, agentId),
    setMaxAgents: (count) => board.setMaxAgents(count),
    pickFolder: async () => {
      const result = await dialog.showOpenDialog(window!, { properties: ['openDirectory', 'createDirectory'] })
      return result.filePaths[0] ?? null
    },
    pickAttachments: async (cardId) => {
      const result = await dialog.showOpenDialog(window!, {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Dosyalar', extensions: ALLOWED_ATTACHMENT_EXTENSIONS }]
      })
      return result.canceled || result.filePaths.length === 0 ? [] : board.addAttachments(cardId, result.filePaths)
    },
    addAttachments: (cardId, paths) => board.addAttachments(cardId, paths),
    removeAttachment: (attachmentId) => board.removeAttachment(attachmentId),
    openAttachment: async (attachmentId) => {
      const { path } = board.getAttachmentFile(attachmentId)
      const error = await shell.openPath(path)
      if (error) {
        throw new BoardError('attachmentFailed')
      }
    },
    getAttachmentThumbnail: (attachmentId) => {
      const { path, mimeType, isImage, size } = board.getAttachmentFile(attachmentId)
      return isImage ? encodeImageDataUrl(path, mimeType, size, 160, 5 * 1024 * 1024) : null
    },
    getStepImage: (cardId, imageId) => {
      const file = board.getStepImageFile(cardId, imageId)
      return file ? encodeImageDataUrl(file.path, file.mimeType, file.size, 1600, 8 * 1024 * 1024) : null
    },
    openStepImage: async (cardId, imageId) => {
      const file = board.getStepImageFile(cardId, imageId)
      if (!file) {
        throw new BoardError('attachmentNotFound')
      }

      const error = await shell.openPath(file.path)
      if (error) {
        throw new BoardError('attachmentFailed')
      }
    }
  }
}

function encodeImageDataUrl(path: string, mimeType: string, size: number, maxWidth: number, maxFallbackBytes: number): string | null {
  const image = nativeImage.createFromPath(path)
  if (!image.isEmpty()) {
    const { width } = image.getSize()
    return (width > maxWidth ? image.resize({ width: maxWidth }) : image).toDataURL()
  }

  // Fallback for formats such as WebP or GIF when nativeImage does not decode them.
  if (size <= maxFallbackBytes) {
    return `data:${mimeType};base64,${readFileSync(path).toString('base64')}`
  }

  return null
}

// The window may use every operation.
function registerApi(operations: Operations): void {
  for (const name of Object.keys(operations) as Operation[]) {
    ipcMain.handle(name, (_, ...values) => runOperation(operations, name, values))
  }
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
