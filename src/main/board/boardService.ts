import type { BoardEvent, BoardList, CardInput, CardView, McpServer, OrchestratorSettings, Permissions, SessionHistory, SessionInput, Settings } from '../../shared/types'
import type { AgentDefinition, AgentOptions } from '../agents/options'
import type { AgentAccess } from '../agents/provider'
import type { AgentRunner } from './agentRunner'
import { getProjects, resolveProject } from './appFolders'
import { BoardError } from './boardError'
import type { ConnectionAnswer } from './boardTools'
import { type Connections, isSame } from './connections'
import type { Database, DecisionRow, SessionRow } from './database'
import type { PermissionStore } from './permissions'
import { type LaunchOptions, Orchestrator } from './orchestrator'
import type { OrchestratorStore } from './orchestratorStore'
import type { ProjectContexts } from './projectContexts'

const MAX_TITLE_LENGTH = 80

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
    private readonly publish: (event: BoardEvent) => void
  ) {
    db.closeInterrupted()
    this.orchestrator = new Orchestrator(db, runner, options, {
      launch: (...values) => this.launch(...values),
      describeTask: buildPrompt,
      getFolder: (card) => (card.kind === 'code' ? resolveProject(this.withFolder(card).folder) : null),
      getSettings: () => this.getOrchestratorSettings()
    }, publish)
  }

  getLists(): BoardList[] {
    return this.db.getLists().map((x) => ({ ...x, context: this.contexts.describe(x.name) }))
  }

  getProjects(): string[] {
    return getProjects(this.options.codeFolders, [
      ...this.contexts.getProjectFolders(),
      ...this.db.getCards().map((x) => x.folder)
    ])
  }

  addList(name: string): void {
    this.db.addList(checkListName(name))
    this.publishLists()
    // They name an orchestrator for every list.
    this.publishSettings()
  }

  renameList(id: number, name: string): void {
    this.db.renameList(id, checkListName(name))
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
    if (orchestrator !== undefined) {
      this.publishCard(orchestrator)
    }

    this.publishLists()
  }

  getCards(): CardView[] {
    return this.db.getCards()
  }

  getSessions(cardId: number): SessionHistory[] {
    return this.db.getHistory(cardId)
  }

  // In a list with a project folder, new cards are meant for the code there.
  create(listId: number, input: Pick<CardInput, 'title' | 'description'> & Partial<CardInput>): CardView {
    this.ensureListExists(listId)
    const projectFolder = this.getProjectFolder(listId)
    const card: CardInput = { kind: projectFolder ? 'code' : 'general', folder: null, ...input }
    return this.publishCard(this.db.addCard(listId, checkInput(card, projectFolder)))
  }

  update(id: number, input: CardInput): void {
    const card = this.db.findCard(id)
    if (card) {
      ensureOnBoard(card)
      this.ensureIdle(id)
      this.db.updateCard(id, checkInput(input, this.getProjectFolder(getListId(card))))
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
    if (card.listId === null || resolveProject(this.getProjectFolder(card.listId)) === null) {
      throw new BoardError('noProjectFolder')
    }

    await this.orchestrator.add(card.listId, id, note.trim())
  }

  // Starts a session without a card on the board. Only called when the user asks for it.
  async startNew({ agentId, prompt, kind, folder }: SessionInput): Promise<number> {
    const agent = this.findAgent(agentId)
    const title = prompt.trim().split('\n', 1)[0].slice(0, MAX_TITLE_LENGTH)
    const card = this.publishCard(this.db.addCard(null, checkInput({ title, description: '', kind, folder })))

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

    if (!this.db.getWaitingDecisions(cardId).some((x) => !x.connection && x.text === text)) {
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

  // Only called when the user answers a proposal. Starts nothing.
  decide(id: number, isApproved: boolean): void {
    const decision = this.db.findDecision(id)
    if (decision?.state !== 'waiting') {
      return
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

  getSettings(): Settings {
    return { permissions: this.permissions.read(), servers: this.connections.describe(), orchestrator: this.getOrchestratorSettings() }
  }

  // Only called when the user changes the settings.
  setPermission(name: keyof Permissions, isOpen: boolean): void {
    this.permissions.set(name, isOpen)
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
    const list = this.db.getLists().find((x) => x.id === getListId(card))
    const answers = previous ? this.db.getUnreportedDecisions(previous.id) : []
    const notes = previous ? describeAnswers(answers) : this.contexts.read(list?.name ?? null, agent.provider)
    const text = [notes?.text, options.context].filter(Boolean).join('\n\n')
    await this.runner.start(
      this.withFolder(card), agent, prompt, previous, text ? { source: notes?.source ?? '', text } : null, this.getAccess(card, options),
      options.orchestratorTools !== undefined || this.orchestrator.isTask(card.id))
    this.db.markReported(answers)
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

  private withFolder(card: CardView): CardView {
    return { ...card, folder: card.folder ?? this.getProjectFolder(getListId(card)) }
  }

  // General cards only search the web, so they get no servers. An agent that shares the project with others gets none
  // either, because nothing limits what a server changes. The same goes for deleting files and for git.
  private getAccess(card: CardView, { writable, canBuild = false, orchestratorTools = [] }: LaunchOptions): AgentAccess {
    const list = this.db.getLists().find((x) => x.id === getListId(card))
    const servers = list && card.kind === 'code' && writable === null ? this.connections.read(list.name) : {}
    return {
      servers, closedTools: this.connections.getClosedTools(servers), writable, canBuild, orchestratorTools,
      permissions: writable === null ? this.permissions.read() : { deleteFiles: false, commit: false, push: false }
    }
  }

  private getProjectFolder(listId: number | null): string | null {
    const list = this.db.getLists().find((x) => x.id === listId)
    return list ? this.contexts.describe(list.name).projectFolder : null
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

function checkInput(input: CardInput, projectFolder: string | null = null): CardInput {
  const title = input.title.trim()
  if (!title) {
    throw new BoardError('invalidCard')
  }

  const folder = input.kind === 'code' ? resolveProject(input.folder) : null
  const usesProjectOfList = input.folder === null && projectFolder !== null
  if (input.kind === 'code' && folder === null && !usesProjectOfList) {
    throw new BoardError('folderNotFound')
  }

  return { title, description: input.description.trim(), kind: input.kind, folder }
}

function describeAnswers(decisions: DecisionRow[]): { source: string; text: string } | null {
  return decisions.length === 0 ? null : {
    source: '',
    text: `The user answered your proposals:\n${decisions.map((x) => `- ${x.state}: ${describeProposal(x)}`).join('\n')}`
  }
}

function describeProposal({ text, connection }: DecisionRow): string {
  return connection ? `connection to the MCP server ${connection.name}` : text
}

function buildPrompt({ title, description }: CardView, note: string): string {
  return [`Task: ${title}`, description, note.trim()].filter(Boolean).join('\n\n')
}
