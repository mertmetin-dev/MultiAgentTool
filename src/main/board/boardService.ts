import {
  type AppearanceSettings, type BoardEvent, type BoardList, type CardInput, type CardView, type Effort, type GitPermission,
  LIST_COLORS, type ListColor, type McpServer, type OrchestratorSettings, type PermissionChoice, type PermissionRequest,
  type Permissions, type SessionHistory, type SessionInput, type Settings
} from '../../shared/types'
import type { AgentDefinition, AgentOptions } from '../agents/options'
import type { AgentAccess } from '../agents/provider'
import { describePermission } from '../agents/rules'
import type { AgentRunner } from './agentRunner'
import type { AppearanceStore } from './appearanceStore'
import { collectReadable, getProjects, resolveProject } from './appFolders'
import { BoardError } from './boardError'
import type { ConnectionAnswer } from './boardTools'
import { type Connections, isSame } from './connections'
import type { Database, DecisionRow, SessionRow } from './database'
import type { EffortStore } from './effortStore'
import { findRequestProblem, isSameRequest } from './permissionRequests'
import type { PermissionStore } from './permissions'
import { type LaunchOptions, Orchestrator } from './orchestrator'
import type { OrchestratorStore } from './orchestratorStore'
import type { ProjectContexts } from './projectContexts'

const MAX_TITLE_LENGTH = 80
// The agent gets the answers of the user before this.
const GO_ON = 'Go on with the task.'

export class BoardService {
  readonly orchestrator: Orchestrator

  constructor(
    private readonly db: Database,
    private readonly runner: AgentRunner,
    private readonly options: AgentOptions,
    private readonly contexts: ProjectContexts,
    private readonly connections: Connections,
    private readonly permissions: PermissionStore,
    private readonly orchestrators: OrchestratorStore,
    private readonly efforts: EffortStore,
    private readonly appearance: AppearanceStore,
    private readonly publish: (event: BoardEvent) => void
  ) {
    db.closeInterrupted()
    this.orchestrator = new Orchestrator(db, runner, options, {
      launch: (...values) => this.launch(...values),
      describeTask: buildPrompt,
      getFolder: (card) => resolveProject(card.folder ?? this.getListFolder(getListId(card))),
      getSettings: () => this.getOrchestratorSettings(),
      getEfforts: (agentId) => this.efforts.getOpen(agentId)
    }, publish)

    runner.onMissing = (cardId, request) => this.requestPermission(cardId, request, '') === null
    // An agent whose requests were answered while it still worked goes on at once. For its orchestrator it never ended.
    const tellOrchestrator = runner.onEnded
    runner.onEnded = (session) => {
      if (runner.isClosing || session.state !== 'finished' || !this.canGoOn(session.id)) {
        tellOrchestrator(session)
        return
      }

      this.goOn(session.cardId).catch((error: unknown) => {
        console.error(`Continuing card ${session.cardId} failed`, error)
        tellOrchestrator(session)
      })
    }
  }

  getLists(): BoardList[] {
    return this.db.getLists().map((x) => ({
      ...x,
      color: x.color && LIST_COLORS.includes(x.color) ? x.color : null,
      context: this.contexts.describe(x.name)
    }))
  }

  getProjects(): string[] {
    return getProjects(this.options.codeFolders, [
      ...this.contexts.getProjectFolders(),
      ...this.db.getCards().map((x) => x.folder)
    ])
  }

  addList(name: string, createFolder = false): void {
    const listName = checkListName(name)
    // First, so there is no list without the folder the user asked for.
    if (createFolder) {
      this.contexts.createProject(listName)
    }

    const id = this.db.addList(listName)
    this.permissions.removeProject(id)
    this.publishLists()
    if (createFolder) {
      this.publishProjects()
    }

    // They name an orchestrator and git permissions for every list.
    this.publishSettings()
  }

  renameList(id: number, name: string): void {
    this.db.renameList(id, checkListName(name))
    this.publishLists()
  }

  setListColor(id: number, color: ListColor | null): void {
    this.ensureListExists(id)
    const valid = color && LIST_COLORS.includes(color) ? color : null
    this.db.setListColor(id, valid)
    this.publishLists()
  }

  moveList(id: number, index: number): void {
    this.ensureListExists(id)
    this.db.placeList(id, index)
    this.publishLists()
  }

  // Only empty lists can go, so no card disappears by accident.
  removeList(id: number): void {
    if (this.db.getCards().some((x) => x.listId === id) || this.orchestrator.describe().some((x) => x.listId === id)) {
      throw new BoardError('listNotEmpty')
    }

    const orchestrator = this.db.findOrchestrator(id)
    this.db.removeList(id)
    this.permissions.removeProject(id)
    if (orchestrator !== undefined) {
      this.publishCard(orchestrator)
    }

    this.publishLists()
    this.publishSettings()
  }

  getCards(): CardView[] {
    return this.db.getCards()
  }

  getSessions(cardId: number): SessionHistory[] {
    return this.db.getHistory(cardId)
  }

  create(listId: number, input: Pick<CardInput, 'title' | 'description'> & Partial<CardInput>): CardView {
    this.ensureListExists(listId)
    return this.publishCard(this.db.addCard(listId, checkInput({ folder: null, ...input })))
  }

  update(id: number, input: CardInput): void {
    const card = this.db.findCard(id)
    if (card) {
      ensureOnBoard(card)
      this.ensureIdle(id)
      this.db.updateCard(id, checkInput(input))
      this.publishCard(id)
    }
  }

  remove(id: number): void {
    this.ensureIdle(id)
    this.orchestrator.release(id)
    this.db.removeCard(id)
    this.publish({ type: 'cardDeleted', cardId: id })
  }

  move(id: number, listId: number, index: number): void {
    this.ensureListExists(listId)
    const card = this.db.findCard(id)
    if (card) {
      ensureOnBoard(card)
      // It would be worked on in another project than the one it was planned for.
      if (card.listId !== listId && this.orchestrator.holds(id)) {
        throw new BoardError('cardWithOrchestrator')
      }

      this.db.placeCard(id, listId, index)
      this.publishCard(id)
    }
  }

  // Only called when the user does it. An agent that has finished does not mean that the task is done.
  setDone(id: number, isDone: boolean): void {
    const card = this.db.findCard(id)
    if (card) {
      ensureOnBoard(card)
      this.ensureIdle(id)
      this.db.setDone(id, isDone)
      this.orchestrator.acceptFailed(id)
      this.publishCard(id)
    }
  }

  setArchived(id: number, isArchived: boolean): void {
    const card = this.db.findCard(id)
    if (!card || card.listId === null || isArchived === (card.archivedAt !== null)) {
      return
    }

    if (isArchived && card.doneAt === null) {
      this.setDone(id, true)
    }

    this.ensureIdle(id)
    this.db.setArchived(id, card.listId, isArchived)
    this.publishCard(id)
  }

  // Leaves out cards that are being worked on again.
  archiveDone(listId: number): void {
    this.db.getCards()
      .filter((x) => x.listId === listId && x.doneAt !== null && !this.runner.isRunning(x.id) && !this.orchestrator.holds(x.id))
      .forEach((x) => this.setArchived(x.id, true))
  }

  // Starts a new session for a card. Only called when the user sends it to an agent, with a note for this session.
  async start(id: number, agentId: string, note = ''): Promise<void> {
    const card = this.db.findCard(id)
    if (!card) {
      return
    }

    const agent = this.findAgent(agentId)
    ensureOnBoard(card)
    this.ensureIdle(id)
    await this.launch(card, agent, buildPrompt(card, note), null)
    // The card has a session of its own now.
    this.orchestrator.release(id)
  }

  // Gives the card to the orchestrator of its project. Only called when the user does that.
  async orchestrate(id: number, note = ''): Promise<void> {
    const card = this.db.findCard(id)
    if (!card) {
      return
    }

    ensureOnBoard(card)
    this.ensureIdle(id)
    // The agents of an orchestrator share a project, so a folder of their own would not do.
    if (card.listId === null || resolveProject(this.getListFolder(card.listId)) === null) {
      const list = this.getLists().find((x) => x.id === card.listId)
      throw new BoardError(list?.context.missingFolder ? 'projectFolderMissing' : 'noProjectFolder')
    }

    await this.orchestrator.add(card.listId, id, note.trim())
  }

  // Starts a session without a card on the board. Only called when the user asks for it.
  async startNew({ agentId, prompt, folder }: SessionInput): Promise<number> {
    const agent = this.findAgent(agentId)
    const title = prompt.trim().split('\n', 1)[0].slice(0, MAX_TITLE_LENGTH)
    const card = this.publishCard(this.db.addCard(null, checkInput({ title, description: '', folder })))

    try {
      await this.launch(card, agent, prompt.trim(), null)
      return card.id
    } catch (error) {
      this.remove(card.id)
      throw error
    }
  }

  // Continues the latest session of the card with the same agent.
  async reply(id: number, text: string): Promise<void> {
    const card = this.db.findCard(id)
    if (!card) {
      return
    }

    if (!text.trim()) {
      throw new BoardError('invalidCard')
    }

    ensureOnBoard(card)
    if (card.orchestrates !== null) {
      return this.orchestrator.reply(card.orchestrates, text.trim())
    }

    this.ensureIdle(id)

    const session = this.db.getLatestSession(id)
    const agent = this.options.list.find((x) => x.id === session?.agentId)
    if (!session?.externalId || !agent) {
      throw new BoardError('noConversation')
    }

    if (!(await this.orchestrator.replyToTask(id, text.trim(), session, agent))) {
      await this.launch(card, agent, text.trim(), session)
    }
  }

  // Keeps the proposal of an agent until the user answers. Returns false when there are no notes to add it to.
  proposeDecision(cardId: number, listId: number | null, text: string): boolean {
    const list = this.db.getLists().find((x) => x.id === listId)
    const session = this.db.getLatestSession(cardId)
    if (!list || !session || this.contexts.describe(list.name).source === null) {
      return false
    }

    if (!this.db.getWaitingDecisions(cardId).some((x) => !x.connection && !x.permission && x.text === text)) {
      this.db.addDecision(session.id, list.name, text, null)
      this.publishDecisions(cardId)
    }

    return true
  }

  // Keeps the settings of an MCP server until the user answers.
  proposeConnection(cardId: number, listId: number | null, name: string, server: McpServer, reason: string): ConnectionAnswer {
    const list = this.db.getLists().find((x) => x.id === listId)
    const session = this.db.getLatestSession(cardId)
    if (!list || !session) {
      return 'noProject'
    }

    const connected = this.connections.read(list.name)
    if (Object.hasOwn(connected, name) && isSame(connected[name], server)) {
      return 'connected'
    }

    const affects = this.connections.getAffected(list.name, name, server)
    if (!this.db.getWaitingDecisions(cardId).some((x) => x.connection?.name === name && isSame(x.connection.server, server))) {
      this.db.addDecision(session.id, list.name, reason, { name, server, affects })
      this.publishDecisions(cardId)
    }

    return 'proposed'
  }

  // Asks the user to open something for the session of the card. Returns why not, in words for the agent, or null.
  requestPermission(cardId: number, request: PermissionRequest, reason: string): string | null {
    const card = this.db.findCard(cardId)
    const session = this.db.getLatestSession(cardId)
    if (!card || !session) {
      return 'This session does not exist any more.'
    }

    const listId = getListId(card)
    const problem = findRequestProblem(request, this.permissions.resolve(listId))
    if (problem !== null) {
      return problem
    }

    const known = this.db.getRequests(session.id).findLast((x) => isSameRequest(x.permission, request))
    if (known?.state === 'approved') {
      return 'The user allowed this already. If it is still refused, end your turn: it opens with the next message you get.'
    }

    if (known?.state !== 'waiting') {
      const agent = this.findAgent(session.agentId)
      const isPrefix = request.action === 'command' && this.options.providers[agent.provider].matchesCommandStart === true
      this.db.addDecision(
        session.id, this.db.getLists().find((x) => x.id === listId)?.name ?? '', reason, null, { ...request, ...(isPrefix && { isPrefix }) })
      this.publishDecisions(cardId)
    }

    return null
  }

  // Only called when the user answers a proposal. Starts nothing, except that an agent goes on with what it was allowed.
  async decide(id: number, isApproved: boolean): Promise<void> {
    const decision = this.db.findDecision(id)
    if (decision?.state !== 'waiting') {
      return
    }

    if (decision.permission) {
      return this.answerRequest(decision, isApproved)
    }

    if (isApproved && decision.connection) {
      this.connections.add(decision.project, decision.connection.name, decision.connection.server)
      this.publishSettings()
    } else if (isApproved) {
      this.contexts.addDecision(decision.project, decision.agentName, decision.text)
    }

    this.db.setDecisionState(id, isApproved ? 'approved' : 'rejected')
    this.publishDecisions(decision.cardId)
  }

  // A running agent goes on when its turn ends.
  private async answerRequest({ id, sessionId, cardId }: DecisionRow & { cardId: number }, isApproved: boolean): Promise<void> {
    this.db.setDecisionState(id, isApproved ? 'approved' : 'rejected')
    this.publishDecisions(cardId)
    if (this.runner.isRunning(cardId)) {
      return
    }

    if (!this.canGoOn(sessionId)) {
      if (!this.hasWaitingRequest(sessionId)) {
        this.orchestrator.tellRejected(cardId)
      }

      return
    }

    try {
      await this.reply(cardId, GO_ON)
    } catch (error) {
      // Such as another agent in the same folder. The user can answer again later.
      this.db.setDecisionState(id, 'waiting')
      this.publishDecisions(cardId)
      throw error
    }
  }

  private hasWaitingRequest(sessionId: number): boolean {
    return this.db.getRequests(sessionId).some((x) => x.state === 'waiting')
  }

  // Whether the user answered everything the agent asked for, and allowed something it does not know of yet.
  private canGoOn(sessionId: number): boolean {
    return !this.hasWaitingRequest(sessionId)
      && this.db.getUnreportedDecisions(sessionId).some((x) => x.permission && x.state === 'approved')
  }

  private async goOn(cardId: number): Promise<void> {
    const session = this.db.getLatestSession(cardId)!
    if (!session.externalId) {
      throw new BoardError('noConversation')
    }

    await this.launch(this.db.findCard(cardId)!, this.findAgent(session.agentId), GO_ON, session)
  }

  getSettings(): Settings {
    const listIds = this.db.getLists().map((x) => x.id)
    return {
      appearance: this.appearance.read(),
      permissions: this.permissions.read(),
      projectPermissions: this.permissions.readProjects(listIds),
      efforts: this.efforts.read(),
      servers: this.connections.describe(),
      orchestrator: this.orchestrators.read(listIds)
    }
  }

  // Only called when the user changes the settings.
  setAppearance(change: Partial<AppearanceSettings>): AppearanceSettings {
    const next = this.appearance.set(change)
    this.publishSettings()
    return next
  }

  setPermission(name: keyof Permissions, isOpen: boolean): void {
    this.permissions.set(name, isOpen)
    this.publishSettings()
  }

  setProjectPermission(listId: number, name: GitPermission, choice: PermissionChoice): void {
    this.ensureListExists(listId)
    this.permissions.setProject(listId, name, choice)
    this.publishSettings()
  }

  setEffort(agentId: string, effort: Effort): void {
    this.efforts.set(this.findAgent(agentId).id, effort)
    this.publishSettings()
  }

  setTool(server: string, tool: string, isOpen: boolean): void {
    this.connections.setTool(server, tool, isOpen)
    this.publishSettings()
  }

  setOrchestrator(listId: number, agentId: string): void {
    this.ensureListExists(listId)
    this.orchestrators.setAgent(listId, this.findAgent(agentId).id)
    this.publishSettings()
  }

  refreshQuotas(): Promise<void> {
    return this.runner.refreshQuotas()
  }

  setMaxAgents(count: number): void {
    this.orchestrators.setMaxAgents(count)
    this.publishSettings()
  }

  async stop(id: number): Promise<void> {
    if (!(await this.orchestrator.stop(id))) {
      await this.runner.stop(id)
    }
  }

  // Starts a new session, or continues the given one. The notes are read again for every new session, so the agent gets
  // them as they are now.
  private async launch(
    card: CardView, agent: AgentDefinition, prompt: string, previous: SessionRow | null, options: LaunchOptions = { writable: null }
  ): Promise<void> {
    const listId = getListId(card)
    const list = this.db.getLists().find((x) => x.id === listId)
    // A conversation can only be continued in the folder it started in.
    const named = previous ? previous.folder ?? card.folder : card.folder ?? this.getListFolder(listId)
    const folder = named === this.runner.getWorkspace(card.id) ? null : named
    // A session without a project or a folder may look into everything, but only changes its own empty folder.
    const canReadAll = listId === null && card.folder === null && folder === null
    const codeFolders = canReadAll ? collectReadable(getProjects(this.options.codeFolders, this.contexts.getProjectFolders())) : []
    const readable = canReadAll ? collectReadable([...this.contexts.getNotesFolders(), ...codeFolders]) : []
    const answers = previous ? this.db.getUnreportedDecisions(previous.id) : []
    const notes = previous
      ? describeAnswers(answers)
      : this.contexts.read(list?.name ?? null, agent.provider, options.writable === null ? folder : null)
    const overview = !previous && canReadAll ? this.contexts.describeOverview(codeFolders) : null
    const text = [notes?.text, overview, options.context].filter(Boolean).join('\n\n')
    // A conversation keeps the effort an orchestrator chose for it.
    const effort = options.effort ?? previous?.effort ?? null
    await this.runner.start(
      { ...card, folder }, agent, prompt, previous, text ? { source: notes?.source ?? '', text } : null,
      { ...this.getAccess(card, options, readable), granted: this.getGranted(previous, options) },
      options.orchestratorTools !== undefined || this.orchestrator.isTask(card.id), this.efforts.resolve(agent.id, effort))
    if (effort && !previous) {
      this.db.setSessionEffort(this.db.getLatestSession(card.id)!.id, effort)
    }
    this.db.markReported(answers)
    if (!previous && card.decisions.some((x) => x.permission)) {
      this.db.closeOldRequests(card.id, this.db.getLatestSession(card.id)!.id)
      this.publishDecisions(card.id)
    }

    // A new session means that there is something left to do.
    if (card.doneAt !== null && !previous) {
      this.db.setDone(card.id, false)
      this.publishCard(card.id)
    }
  }

  private getOrchestratorSettings(): OrchestratorSettings {
    return this.orchestrators.read(this.db.getLists().map((x) => x.id))
  }

  private ensureIdle(id: number): void {
    if (this.runner.isRunning(id)) {
      throw new BoardError('cardRunning')
    }

    if (this.orchestrator.holds(id)) {
      throw new BoardError('cardWithOrchestrator')
    }
  }

  // An agent that shares the project with others gets no servers, because nothing limits what a server changes. The same
  // goes for deleting files and for git, also for a session that may read all projects.
  private getAccess(card: CardView, { writable, canBuild = false, orchestratorTools = [] }: LaunchOptions, readable: string[] = []): AgentAccess {
    const list = this.db.getLists().find((x) => x.id === getListId(card))
    const servers = list && writable === null ? this.connections.read(list.name) : {}
    const allowed = this.permissions.resolve(list?.id ?? null)
    const closed = { deleteFiles: false, commit: false, push: false }
    return {
      servers, closedTools: this.connections.getClosedTools(servers), readable, writable, canBuild, orchestratorTools,
      permissions: writable !== null ? { ...closed, publishArtifacts: false } : readable.length > 0 ? { ...allowed, ...closed } : allowed
    }
  }

  // Counts for one conversation, and only while its agent has the whole project.
  private getGranted(previous: SessionRow | null, { writable }: LaunchOptions): PermissionRequest[] {
    return previous && writable === null
      ? this.db.getRequests(previous.id).filter((x) => x.state === 'approved').map((x) => x.permission)
      : []
  }

  // Where the cards of the list without a folder of their own work. It can be a code folder that can not be reached,
  // so that nothing starts somewhere else instead.
  private getListFolder(listId: number | null): string | null {
    const list = this.db.getLists().find((x) => x.id === listId)
    return list ? this.contexts.describe(list.name).folder : null
  }

  private findAgent(id: string): AgentDefinition {
    const agent = this.options.list.find((x) => x.id === id)
    if (!agent) {
      throw new BoardError('unknownAgent')
    }

    return agent
  }

  private ensureListExists(id: number): void {
    if (!this.db.getLists().some((x) => x.id === id)) {
      throw new BoardError('unknownList')
    }
  }

  publishLists(): void {
    this.publish({ type: 'lists', lists: this.getLists() })
  }

  publishProjects(): void {
    this.publish({ type: 'projects', projects: this.getProjects(), listNames: this.contexts.getProjects() })
  }

  publishSettings(): void {
    this.publish({ type: 'settings', settings: this.getSettings() })
  }

  private publishDecisions(cardId: number): void {
    this.publish({ type: 'decisions', cardId, decisions: this.db.getWaitingDecisions(cardId) })
  }

  private publishCard(id: number): CardView {
    const card = this.db.findCard(id)!
    this.publish({ type: 'card', card })
    return card
  }
}

function ensureOnBoard({ archivedAt }: CardView): void {
  if (archivedAt !== null) {
    throw new BoardError('cardArchived')
  }
}

// An orchestrator is not in the list of its project.
function getListId({ listId, orchestrates }: CardView): number | null {
  return listId ?? orchestrates
}

function checkListName(name: string): string {
  if (!name.trim()) {
    throw new BoardError('invalidList')
  }

  return name.trim()
}

function checkInput(input: CardInput): CardInput {
  const title = input.title.trim()
  if (!title) {
    throw new BoardError('invalidCard')
  }

  const folder = resolveProject(input.folder)
  if (input.folder !== null && folder === null) {
    throw new BoardError('folderNotFound')
  }

  return { title, description: input.description.trim(), folder }
}

function describeAnswers(decisions: DecisionRow[]): { source: string; text: string } | null {
  return decisions.length === 0 ? null : {
    source: '',
    text: `The user answered your proposals:\n${decisions.map((x) => `- ${x.state}: ${describeProposal(x)}`).join('\n')}`
  }
}

function describeProposal({ text, connection, permission }: DecisionRow): string {
  return permission ? `permission to ${describePermission(permission)}`
    : connection ? `connection to the MCP server ${connection.name}` : text
}

function buildPrompt({ title, description }: CardView, note: string): string {
  return [`Task: ${title}`, description, note.trim()].filter(Boolean).join('\n\n')
}
