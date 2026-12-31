import { existsSync } from 'node:fs'
import {
  type AgentsAccess, type AppearanceSettings, type AttachmentView, type BoardEvent, type BoardList, type CardInput, type CardView,
  type Effort, type GitPermission, LIST_COLORS, type ListColor, type McpServer, type OrchestratorSettings, type PermissionChoice,
  type PermissionRequest, type Permissions, type ProviderSkills, type SessionHistory, type SessionInput, type Settings
} from '../../shared/types'
import type { AgentDefinition, AgentOptions } from '../agents/options'
import type { AgentAccess } from '../agents/provider'
import { describePermission } from '../agents/rules'
import type { AgentRunner } from './agentRunner'
import type { AppearanceStore } from './appearanceStore'
import { collectReadable, getProjects, resolveProject } from './appFolders'
import type { AttachmentStore } from './attachments'
import { BoardError } from './boardError'
import type { ConnectionAnswer } from './boardTools'
import { type Connections, isSame } from './connections'
import { type Database, type DecisionRow, type SessionRow, toAttachmentView, toSessionView } from './database'
import { isNoteDecision, isPermissionDecision, type RemoteApproval } from './decisions'
import type { EffortStore } from './effortStore'
import { buildHandoffContext, carryOverPermissions } from './handoff'
import { canAllowAlwaysRemotely, findRequestProblem, isBuildCommand, isSameRequest, isStillAllowed } from './permissionRequests'
import type { PermissionStore } from './permissions'
import { type LaunchOptions, Orchestrator } from './orchestrator'
import type { OrchestratorStore } from './orchestratorStore'
import type { ProjectContexts } from './projectContexts'
import { readSkills } from './skills'
import { extractStepImages, type ResolvedStepImage, toStepImageViews } from './stepImages'

const MAX_TITLE_LENGTH = 80
// The agent gets the answers of the user before this.
const GO_ON = 'Go on with the task.'

export class BoardService {
  readonly orchestrator: Orchestrator

  // The saved permissions the latest agent of a card was started with.
  private readonly startedWith = new Map<number, PermissionRequest[]>()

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
    private readonly attachments: AttachmentStore,
    private readonly publish: (event: BoardEvent) => void,
    // Whether agents may build and test for a message from the phone. Set on the computer only.
    private readonly mayRemoteBuild: () => boolean = () => false
  ) {
    db.closeInterrupted()
    this.orchestrator = new Orchestrator(db, runner, options, {
      launch: (...values) => this.launch(...values),
      describeTask: buildPrompt,
      getFolder: (card) => resolveProject(card.folder ?? this.getListFolder(getListId(card))),
      getListFolder: (listId) => resolveProject(this.getListFolder(listId)),
      createCard: (listId, input) => this.create(listId, input),
      getSettings: () => this.getOrchestratorSettings(),
      getAlways: (listId) => this.getAlways(listId),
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

  getSkills(): ProviderSkills[] {
    return readSkills(this.options, this.getProjects(), (provider) => this.contexts.getSkillNoteFolders(provider))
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

  // A hidden list only leaves the board. Agents and orchestrators use it as before.
  setListHidden(id: number, isHidden: boolean): void {
    this.ensureListExists(id)
    this.db.setListHidden(id, isHidden)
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
    return this.db.getHistoryWithFolders(cardId).map(({ session, steps }) => ({
      session: toSessionView(session),
      steps: steps.map((step) => {
        if (step.kind !== 'text') {
          return step
        }

        const images = toStepImageViews(extractStepImages(step.body, session.folder))
        return images.length > 0 ? { ...step, images } : step
      })
    }))
  }

  getStepImageFile(cardId: number, imageId: string): ResolvedStepImage | null {
    for (const { session, steps } of this.db.getHistoryWithFolders(cardId)) {
      for (const step of steps) {
        if (step.kind !== 'text') {
          continue
        }

        const found = extractStepImages(step.body, session.folder).find((x) => x.id === imageId)
        if (found) {
          return found
        }
      }
    }

    return null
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

  // Like update, but the folder stays as it is, also one that can not be reached now. Null keeps a text.
  editText(id: number, title: string | null, description: string | null): void {
    const card = this.db.findCard(id)
    if (!card) {
      return
    }

    ensureOnBoard(card)
    this.ensureIdle(id)
    // A card without a list has no description to edit.
    if (description !== null && card.listId === null) {
      throw new BoardError('invalidCard')
    }

    this.db.updateCard(id, {
      title: checkTitle(title ?? card.title),
      description: description === null ? card.description : description.trim(),
      folder: card.folder
    })
    this.publishCard(id)
  }

  remove(id: number): void {
    this.ensureIdle(id)
    this.orchestrator.release(id)
    this.db.removeCard(id)
    this.attachments.removeCardFolder(id)
    this.publish({ type: 'cardDeleted', cardId: id })
  }

  // Only called when the user deletes a session. Saved permissions of the list stay.
  removeSession(sessionId: number): void {
    const session = this.db.findSession(sessionId)
    if (!session) {
      return
    }

    const { cardId } = session
    if (session.state === 'running') {
      throw new BoardError('cardRunning')
    }

    // An orchestrator goes on with the latest session, and would take an older one for it.
    const isLatest = this.db.getLatestSession(cardId)!.id === sessionId
    if (isLatest && (this.orchestrator.holds(cardId) || this.orchestrator.isTask(cardId))) {
      throw new BoardError('sessionWithOrchestrator')
    }

    this.db.removeSession(sessionId)
    const card = this.db.findCard(cardId)!
    // Without a session, a card that is in no list could not be found anywhere.
    if (card.listId === null && card.orchestrates === null && !card.session) {
      this.remove(cardId)
      return
    }

    this.publish({ type: 'sessionDeleted', card, sessionId })
  }

  async addAttachments(cardId: number, paths: string[]): Promise<AttachmentView[]> {
    const card = this.db.findCard(cardId)
    if (!card || card.listId === null || card.orchestrates !== null) {
      throw new BoardError('invalidCard')
    }

    ensureOnBoard(card)
    this.ensureIdle(cardId)
    const added: AttachmentView[] = []
    for (const sourcePath of paths) {
      const saved = await this.attachments.save(cardId, sourcePath)
      try {
        const row = this.db.addAttachment(cardId, saved)
        added.push(toAttachmentView(row))
      } catch (error) {
        this.attachments.removeFile(cardId, saved.storedName, saved.textName)
        throw error
      }
    }

    if (added.length > 0) {
      this.publishAttachments(cardId)
    }

    return added
  }

  removeAttachment(attachmentId: number): void {
    const row = this.db.findAttachment(attachmentId)
    if (!row) {
      return
    }

    const card = this.db.findCard(row.cardId)
    if (card) {
      ensureOnBoard(card)
      this.ensureIdle(card.id)
    }

    this.db.removeAttachment(attachmentId)
    this.attachments.removeFile(row.cardId, row.storedName, row.textName)
    this.publishAttachments(row.cardId)
  }

  getAttachmentFile(attachmentId: number): { path: string; mimeType: string; isImage: boolean; size: number } {
    const row = this.db.findAttachment(attachmentId)
    if (!row) {
      throw new BoardError('attachmentNotFound')
    }

    const path = this.attachments.getFilePath(row.cardId, row.storedName)
    if (!existsSync(path)) {
      throw new BoardError('attachmentNotFound')
    }

    return { path, mimeType: row.mimeType, isImage: row.isImage, size: row.size }
  }

  move(id: number, listId: number, index: number): void {
    this.ensureListExists(listId)
    const card = this.db.findCard(id)
    // Sessions without a card on the board and orchestrators are in no list, and stay that way.
    if (card && card.listId !== null) {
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
  async start(id: number, agentId: string, note = '', isRemote = false): Promise<void> {
    const card = this.db.findCard(id)
    if (!card) {
      return
    }

    const agent = this.findAgent(agentId)
    ensureOnBoard(card)
    this.ensureIdle(id)
    await this.launch(card, agent, buildPrompt(card, note), null, { writable: null, isRemote })
    // The card has a session of its own now.
    this.orchestrator.release(id)
  }

  // Hands a card over to another agent in a fresh session with a summary of the previous session's work.
  // If an agent is still running on the card, it is stopped first.
  async handoff(id: number, agentId: string, note = '', isRemote = false): Promise<void> {
    const card = this.db.findCard(id)
    if (!card) {
      return
    }

    const agent = this.findAgent(agentId)
    ensureOnBoard(card)
    if (card.orchestrates !== null) {
      this.ensureListExists(card.orchestrates)
      this.orchestrators.setAgent(card.orchestrates, agent.id)
      this.publishSettings()
      await this.orchestrator.handoff(card.orchestrates, note.trim(), isRemote)
      return
    }

    if (this.orchestrator.holds(id)) {
      throw new BoardError('cardWithOrchestrator')
    }

    if (!this.db.getLatestSession(id)) {
      throw new BoardError('noConversation')
    }

    if (this.runner.isRunning(id)) {
      await this.runner.stop(id)
    }

    const previous = this.db.getLatestSession(id)!
    const listId = getListId(card)
    const context = buildHandoffContext(this.db.getHistory(id)) ?? undefined
    const previousProvider = this.options.list.find((x) => x.id === previous.agentId)?.provider ?? null
    const permissions = this.permissions.resolve(listId)
    const approved = this.db.getRequests(previous.id).filter((x) => x.state === 'approved').map((x) => x.permission)
    const carriedPermissions = carryOverPermissions(approved, previousProvider, agent.provider)
      .filter((x) => isStillAllowed(x, permissions, this.permissions.folder))
    const prompt = card.listId !== null
      ? buildPrompt(card, note)
      : note.trim() || 'Continue the task from the previous session.'

    await this.launch(
      card, agent, prompt, null,
      { writable: null, isRemote, context, folder: previous.folder, carriedPermissions },
      previous.access
    )
    this.orchestrator.release(id)
  }

  // Gives the card to the orchestrator of its project. Only called when the user does that.
  async orchestrate(id: number, note = '', isRemote = false): Promise<void> {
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

    await this.orchestrator.add(card.listId, id, note.trim(), isRemote)
  }

  // Starts a session without a card on the board. Only called when the user asks for it in the desktop UI.
  async startNew({ agentId, prompt, folder, access = 'readOnly' }: SessionInput): Promise<number> {
    const agent = this.findAgent(agentId)
    const agentsAccess: AgentsAccess | null =
      folder === null && (access === 'agentsFiles' || access === 'agentsFull') ? access : null
    const targetFolder = agentsAccess !== null ? resolveProject(this.options.mainFolder) : folder
    if (agentsAccess !== null && targetFolder === null) {
      throw new BoardError('folderNotFound')
    }

    const title = prompt.trim().split('\n', 1)[0].slice(0, MAX_TITLE_LENGTH)
    const card = this.publishCard(this.db.addCard(null, checkInput({ title, description: '', folder: targetFolder })))

    try {
      await this.launch(card, agent, prompt.trim(), null, { writable: null }, agentsAccess)
      return card.id
    } catch (error) {
      this.remove(card.id)
      throw error
    }
  }

  // Like startNew, but the session belongs to a new card of a list, with the folder and the permissions of that list.
  // Only called when the user asks for it. The card goes again when the agent can not start.
  async startInList(listId: number, agentId: string, prompt: string, isRemote = false): Promise<void> {
    const description = prompt.trim()
    const title = description.split('\n', 1)[0].slice(0, MAX_TITLE_LENGTH)
    const card = this.create(listId, { title, description: description === title ? '' : description })

    try {
      await this.start(card.id, agentId, '', isRemote)
    } catch (error) {
      this.remove(card.id)
      throw error
    }
  }

  // Continues the latest session of the card with the same agent.
  async reply(id: number, text: string, isRemote?: boolean): Promise<void> {
    const card = this.db.findCard(id)
    if (!card) {
      return
    }

    if (!text.trim()) {
      throw new BoardError('invalidCard')
    }

    ensureOnBoard(card)
    if (card.orchestrates !== null) {
      return this.orchestrator.reply(card.orchestrates, text.trim(), isRemote)
    }

    this.ensureIdle(id)

    const session = this.db.getLatestSession(id)
    const agent = this.options.list.find((x) => x.id === session?.agentId)
    if (!session?.externalId || !agent) {
      throw new BoardError('noConversation')
    }

    if (!(await this.orchestrator.replyToTask(id, text.trim(), session, agent, isRemote))) {
      await this.launch(card, agent, text.trim(), session, { writable: null, isRemote })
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
    const problem = findRequestProblem(request, this.permissions.resolve(listId), this.permissions.folder)
    if (problem !== null) {
      return problem
    }

    if (session.isRemote && !this.mayRemoteBuild() && isBuildCommand(request)) {
      return 'Builds and tests are closed for messages from the phone. Go on without it and say what is left to check.'
    }

    const known = this.db.getRequests(session.id).findLast((x) => isSameRequest(x.permission, request))
    if (known?.state === 'approved' || this.startedWith.get(cardId)?.some((x) => isSameRequest(x, request))) {
      return 'The user allowed this already. If it is still refused, end your turn: it opens with the next message you get.'
    }

    if (known?.state !== 'waiting') {
      const agent = this.findAgent(session.agentId)
      const isPrefix = request.action === 'command' && this.options.providers[agent.provider].matchesCommandStart === true
      const id = this.db.addDecision(
        session.id, this.db.getLists().find((x) => x.id === listId)?.name ?? '', reason, null, { ...request, ...(isPrefix && { isPrefix }) })
      // Saved after this agent started. The user is not asked again, and the agent goes on after its turn.
      if (this.getAlways(listId).some((x) => isSameRequest(x, request))) {
        this.db.setDecisionState(id, 'approved')
      }

      this.publishDecisions(cardId)
    }

    return null
  }

  // A phone only sees and uses the cards of the lists and their orchestrators. A session started without a card can
  // have any folder and full access, so it stays on the computer.
  isRemoteCard(id: number): boolean {
    return this.db.isProjectCard(id) && !this.db.getLatestSession(id)?.access
  }

  // Only a card of a list can be started from the phone, not an orchestrator.
  canStartRemotely(id: number): boolean {
    return this.isRemoteCard(id) && this.db.findCard(id)!.listId !== null
  }

  getRemoteApproval(id: number): RemoteApproval {
    const decision = this.db.findDecision(id)
    if (decision?.state !== 'waiting') {
      return 'closed'
    }

    if (!this.isRemoteCard(decision.cardId)) {
      return 'local'
    }

    if (isNoteDecision(decision)) {
      return 'note'
    }

    if (!isPermissionDecision(decision)) {
      return 'local'
    }

    const card = this.db.findCard(decision.cardId)!
    const listId = getListId(card)!
    const folder = resolveProject(card.folder ?? this.getListFolder(listId))
    return canAllowAlwaysRemotely(decision.permission!, folder) ? 'listRequest' : 'request'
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

  // Only called when the user allows a request for good. It answers the request and saves exactly it for the list.
  async allowAlways(id: number): Promise<void> {
    const decision = this.db.findDecision(id)
    if (decision?.state !== 'waiting' || !decision.permission) {
      return
    }

    const listId = getListId(this.db.findCard(decision.cardId)!)
    if (listId === null) {
      return
    }

    // First, so nothing is saved when the agent can not go on and the request waits again.
    await this.answerRequest(decision, true)
    this.permissions.addAlways(listId, decision.permission)
    this.publishSettings()
  }

  removeAlways(listId: number, permission: PermissionRequest): void {
    this.ensureListExists(listId)
    this.permissions.removeAlways(listId, permission)
    this.publishSettings()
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
      savedPermissions: Object.fromEntries(listIds.map((id) => [id, this.permissions.readAlways(id)])),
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
    this.orchestrator.onModelChanged(listId)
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
    card: CardView, agent: AgentDefinition, prompt: string, previous: SessionRow | null, options: LaunchOptions = { writable: null },
    initialAccess: AgentsAccess | null = null
  ): Promise<void> {
    const listId = getListId(card)
    const list = this.db.getLists().find((x) => x.id === listId)
    const agentsAccess = previous ? previous.access : initialAccess
    // A conversation can only be continued in the folder it started in. A handoff also stays in that folder.
    const named = previous ? previous.folder ?? card.folder : options.folder ?? card.folder ?? this.getListFolder(listId)
    const folder = named === this.runner.getWorkspace(card.id) ? null : named
    // A session without a project or a folder may look into everything, but only changes its own empty folder.
    const canReadAll = listId === null && card.folder === null && folder === null && agentsAccess === null
    const codeFolders = canReadAll ? collectReadable(getProjects(this.options.codeFolders, this.contexts.getProjectFolders())) : []
    const readable = canReadAll ? collectReadable([...this.contexts.getNotesFolders(), ...codeFolders]) : []
    const answers = previous ? this.db.getUnreportedDecisions(previous.id) : []
    const notes = previous
      ? describeAnswers(answers)
      : this.contexts.read(list?.name ?? null, agent.provider, options.writable === null ? folder : null)
    const overview = !previous && canReadAll ? this.contexts.describeOverview(codeFolders) : null
    const attachmentRows = this.db.getAttachmentRows(card.id)
    const preparedAttachments = this.attachments.needsConversion(card.id, attachmentRows)
      ? await this.attachments.prepareForAgent(
          card.id,
          attachmentRows,
          (attachmentId, textName) => this.db.setAttachmentTextName(attachmentId, textName)
        )
      : this.attachments.describeForAgent(card.id, attachmentRows)
    const text = [notes?.text, overview, options.context, preparedAttachments?.text].filter(Boolean).join('\n\n')
    // A conversation keeps the effort an orchestrator chose for it.
    const effort = options.effort ?? previous?.effort ?? null
    const always = this.getAlways(listId).filter((x) => options.writable === null || x.action === 'read')
    // A start that is refused leaves a running agent as it is.
    if (!this.runner.isRunning(card.id)) {
      this.startedWith.set(card.id, always)
    }

    const isRemote = options.isRemote ?? Boolean(previous?.isRemote)
    await this.runner.start(
      { ...card, folder }, agent, prompt, previous, text ? { source: notes?.source ?? '', text } : null,
      {
        ...this.getAccess(card, { ...options, isRemote }, readable, preparedAttachments?.folder ?? null, agentsAccess),
        granted: this.getGranted(previous, options, always)
      },
      options.orchestratorTools !== undefined || this.orchestrator.isTask(card.id), this.efforts.resolve(agent.id, effort))
    // Right after the start, so it is stored before the agent can ask for anything.
    const newSessionId = this.db.getLatestSession(card.id)!.id
    this.db.setSessionRemote(newSessionId, isRemote)
    if (effort && !previous) {
      this.db.setSessionEffort(newSessionId, effort)
    }
    if (!previous && options.writable === null && options.carriedPermissions) {
      for (const permission of options.carriedPermissions) {
        this.db.addApprovedRequest(newSessionId, list?.name ?? '', permission)
      }
    }
    this.db.markReported(answers)
    if (!previous && card.decisions.some((x) => x.permission)) {
      this.db.closeOldRequests(card.id, newSessionId)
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
  private getAccess(
    card: CardView, { writable, canBuild = false, orchestratorTools = [], isRemote = false }: LaunchOptions,
    readable: string[] = [], attachmentFolder: string | null = null, agentsAccess: AgentsAccess | null = null
  ): AgentAccess {
    const isRemoteLimited = isRemote && !this.mayRemoteBuild()
    const list = this.db.getLists().find((x) => x.id === getListId(card))
    const servers = list && writable === null ? this.connections.read(list.name) : {}
    const allowed = this.permissions.resolve(list?.id ?? null)
    const closed = { deleteFiles: false, commit: false, push: false }
    const permissions: Permissions =
      agentsAccess === 'agentsFull' ? { ...allowed, deleteFiles: true, commit: true, push: true }
        : agentsAccess === 'agentsFiles' ? { ...allowed, deleteFiles: true, commit: false, push: false }
          : writable !== null ? { ...closed, publishArtifacts: false }
            : readable.length > 0 ? { ...allowed, ...closed }
              : allowed
    return {
      servers, closedTools: this.connections.getClosedTools(servers), readable, agentsAccess, attachmentFolder, writable,
      canBuild: canBuild && !isRemoteLimited, isRemoteLimited, orchestratorTools, permissions
    }
  }

  // What the user allowed for the conversation counts only while its agent has the whole project. Of the saved
  // permissions, an agent that shares the project only gets those for reading, which can not get in the way of others.
  private getGranted(previous: SessionRow | null, { writable, carriedPermissions }: LaunchOptions, always: PermissionRequest[]): PermissionRequest[] {
    const approved = writable !== null
      ? []
      : previous
        ? this.db.getRequests(previous.id).filter((x) => x.state === 'approved').map((x) => x.permission)
        : (carriedPermissions ?? [])
    return [...approved, ...always.filter((x) => !approved.some((y) => isSameRequest(x, y)))]
  }

  // The saved permissions of a list that count with its settings as they are now.
  private getAlways(listId: number | null): PermissionRequest[] {
    if (listId === null) {
      return []
    }

    const permissions = this.permissions.resolve(listId)
    return this.permissions.readAlways(listId).filter((x) => isStillAllowed(x, permissions, this.permissions.folder))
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

  private publishAttachments(cardId: number): void {
    this.publish({ type: 'attachments', cardId, attachments: this.db.getAttachments(cardId) })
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

function checkTitle(text: string): string {
  const title = text.trim()
  if (!title) {
    throw new BoardError('invalidCard')
  }

  return title
}

function checkInput(input: CardInput): CardInput {
  const title = checkTitle(input.title)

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
