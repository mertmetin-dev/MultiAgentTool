import type { BoardEvent, BoardList, CardInput, CardView, McpServer, Permissions, SessionHistory, SessionInput, Settings } from '../../shared/types'
import type { AgentDefinition, AgentOptions } from '../agents/options'
import type { AgentAccess } from '../agents/provider'
import type { AgentRunner } from './agentRunner'
import { getProjects, resolveProject } from './appFolders'
import { BoardError } from './boardError'
import type { ConnectionAnswer } from './boardTools'
import { type Connections, isSame } from './connections'
import type { Database, DecisionRow } from './database'
import type { PermissionStore } from './permissions'
import type { Preface, ProjectContexts } from './projectContexts'

const MAX_TITLE_LENGTH = 80

export class BoardService {
  constructor(
    private readonly db: Database,
    private readonly runner: AgentRunner,
    private readonly options: AgentOptions,
    private readonly contexts: ProjectContexts,
    private readonly connections: Connections,
    private readonly permissions: PermissionStore,
    private readonly publish: (event: BoardEvent) => void
  ) {
    db.closeInterrupted()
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
    if (this.db.getCards().some((x) => x.listId === id)) {
      throw new BoardError('listNotEmpty')
    }

    this.db.removeList(id)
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
      this.ensureIdle(id)
      this.db.updateCard(id, checkInput(input, this.getProjectFolder(card.listId)))
      this.publishCard(id)
    }
  }

  remove(id: number): void {
    this.ensureIdle(id)
    this.db.removeCard(id)
    this.publish({ type: 'cardDeleted', cardId: id })
  }

  move(id: number, listId: number, index: number): void {
    this.ensureListExists(listId)
    if (this.db.findCard(id)) {
      this.db.placeCard(id, listId, index)
      this.publishCard(id)
    }
  }

  // Starts a new session for a card. Only called when the user sends it to an agent, with a note for this session.
  async start(id: number, agentId: string, note = ''): Promise<void> {
    const card = this.db.findCard(id)
    if (!card) {
      return
    }

    const agent = this.findAgent(agentId)
    this.ensureIdle(id)

    // Read again for every start, so the agent gets the notes as they are now.
    const list = this.db.getLists().find((x) => x.id === card.listId)
    const notes = this.contexts.read(list?.name ?? null, agent.provider)
    await this.runner.start(this.withFolder(card), agent, buildPrompt(card, note), null, notes, this.getAccess(card))
  }

  // Starts a session without a card on the board. Only called when the user asks for it.
  async startNew({ agentId, prompt, kind, folder }: SessionInput): Promise<number> {
    const agent = this.findAgent(agentId)
    const title = prompt.trim().split('\n', 1)[0].slice(0, MAX_TITLE_LENGTH)
    const card = this.publishCard(this.db.addCard(null, checkInput({ title, description: '', kind, folder })))

    try {
      await this.runner.start(card, agent, prompt.trim(), null, this.contexts.read(null, agent.provider), this.getAccess(card))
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

    this.ensureIdle(id)
    if (!text.trim()) {
      throw new BoardError('invalidCard')
    }

    const session = this.db.getLatestSession(id)
    const agent = this.options.list.find((x) => x.id === session?.agentId)
    if (!session?.externalId || !agent) {
      throw new BoardError('noConversation')
    }

    const answers = this.db.getUnreportedDecisions(session.id)
    await this.runner.start(this.withFolder(card), agent, text.trim(), session, describeAnswers(answers), this.getAccess(card))
    this.db.markReported(answers)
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
    return { permissions: this.permissions.read(), servers: this.connections.describe() }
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

  stop(id: number): Promise<void> {
    return this.runner.stop(id)
  }

  private ensureIdle(id: number): void {
    if (this.runner.isRunning(id)) {
      throw new BoardError('cardRunning')
    }
  }

  private withFolder(card: CardView): CardView {
    return { ...card, folder: card.folder ?? this.getProjectFolder(card.listId) }
  }

  // General cards only search the web, so they get no servers.
  private getAccess({ kind, listId }: CardView): AgentAccess {
    const list = this.db.getLists().find((x) => x.id === listId)
    const servers = list && kind === 'code' ? this.connections.read(list.name) : {}
    return { servers, closedTools: this.connections.getClosedTools(servers), permissions: this.permissions.read() }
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

function describeAnswers(decisions: DecisionRow[]): Preface | null {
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
