// Types used by both the main process and the user interface.

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type SessionState = 'running' | 'finished' | 'failed' | 'stopped'
export const LIST_COLORS = ['blue', 'teal', 'green', 'amber', 'rose', 'purple'] as const
export type ListColor = (typeof LIST_COLORS)[number]
export const THEME_MODES = ['system', 'light', 'dark'] as const
export type ThemeMode = (typeof THEME_MODES)[number]
export const ACCENT_COLORS = ['indigo', 'blue', 'teal', 'green', 'amber', 'rose', 'purple'] as const
export type AccentColor = (typeof ACCENT_COLORS)[number]

export interface AppearanceSettings {
  theme: ThemeMode
  accent: AccentColor
}

export const DEFAULT_APPEARANCE: AppearanceSettings = { theme: 'system', accent: 'indigo' }
// A connection step says that an MCP server can not be reached.
export type StepKind = 'user' | 'text' | 'thinking' | 'tool' | 'agent' | 'connection'
// A denied step was never carried out, because the agent has no permission for it.
export type StepState = 'running' | 'done' | 'failed' | 'denied'

export interface CardInput {
  title: string
  description: string
  // Project folder the agent works in. Null stands for the folder of the list.
  folder: string | null
}

// How a session without a project folder may access the configured main folder (~/Agents).
export type AgentsAccess = 'agentsFiles' | 'agentsFull'
export type SessionAccess = 'readOnly' | AgentsAccess

// What a session that does not start from the board needs.
export interface SessionInput {
  agentId: string
  prompt: string
  folder: string | null
  // Only used when folder is null. Defaults to 'readOnly'.
  access?: SessionAccess
}

// How to reach an MCP server, and which of its tools agents may use. It has either a command or a url.
// Texts can name environment variables as ${NAME}, so secrets stay out of the settings.
export interface McpServer {
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  allowedTools: string[]
}

// What agents may do on code cards besides changing files. True when the user opened it.
export interface Permissions {
  deleteFiles: boolean
  commit: boolean
  push: boolean
  // Publishing sends content to claude.ai. Only Claude has a tool for it.
  publishArtifacts: boolean
}

export type PermissionChoice = 'inherit' | 'open' | 'blocked'

export interface ProjectPermissions {
  commit: PermissionChoice
  push: PermissionChoice
}

export type GitPermission = keyof ProjectPermissions

export interface ServerSettings {
  name: string
  // Projects that use the server.
  projects: string[]
  tools: { name: string; isOpen: boolean }[]
  // False until an agent reached the server and reported all of its tools.
  isComplete: boolean
}

export interface OrchestratorSettings {
  // How many agents orchestrators may have running at the same time, all projects together.
  maxAgents: number
  // Agent that runs the orchestrator, by the id of the list.
  agents: Record<number, string>
}

export interface Settings {
  appearance: AppearanceSettings
  permissions: Permissions
  // Commit and push per list id.
  projectPermissions: Record<number, ProjectPermissions>
  // What the user always allows, per list id.
  savedPermissions: Record<number, PermissionRequest[]>
  // Chosen effort per agent id.
  efforts: Record<string, Effort>
  orchestrator: OrchestratorSettings
  // Null when the file with the servers can not be read.
  servers: ServerSettings[] | null
}

// Settings an agent proposes for its project.
export interface ConnectionProposal {
  name: string
  server: McpServer
  // Other projects that use the server and would get the new settings too.
  affects: string[]
}

// One command, file or folder an agent needs that is not open to it.
export interface PermissionRequest {
  action: 'command' | 'read' | 'write'
  // The whole command, or an absolute path.
  target: string
  // True when the tool of the agent also opens the command with anything written after it.
  isPrefix?: boolean
}

// Something an agent wants to have saved or opened. That only happens when the user approves it.
export interface Decision {
  id: number
  // Name of the list, and so of the project, it is for. Empty for a request of a session without one.
  project: string
  // The decision for the notes, or the reason for the connection or the permission. Only the last can be empty.
  text: string
  // Both are null when the decision is for the notes.
  connection: ConnectionProposal | null
  permission: PermissionRequest | null
}

export interface AttachmentView {
  id: number
  cardId: number
  name: string
  mimeType: string
  size: number
  isImage: boolean
  createdAt: string
}

export interface CardView extends CardInput {
  id: number
  // Null when the session was started without a card on the board.
  listId: number | null
  position: number
  // The list whose orchestrator this is. Null for every other card.
  orchestrates: number | null
  // When the user marked it as done, and when it left the list for the archive. Null when that did not happen.
  doneAt: string | null
  archivedAt: string | null
  // The latest session of the card.
  session: SessionView | null
  // Decisions that wait for an answer of the user.
  decisions: Decision[]
  // Files attached to the card.
  attachments: AttachmentView[]
}

// One conversation between a card and an agent. Replies continue the same session.
export interface SessionView {
  id: number
  cardId: number
  agentId: string
  agentName: string
  state: SessionState
  error: string | null
  startedAt: string
  endedAt: string | null
  // Tokens read from the cache are not included.
  inputTokens: number
  outputTokens: number
  canContinue: boolean
}

export interface StepImageView {
  id: string
  name: string
}

export interface StepView {
  cardId: number
  sessionId: number
  // Identifies the step inside its session, so later events can update it.
  key: string
  // Key of the agent step that started the sub-agent this step belongs to.
  parentKey: string | null
  kind: StepKind
  state: StepState
  // For steps of the user: where the project notes sent along come from.
  title: string
  body: string
  output: string
  // Local image files referenced in this step's text.
  images?: StepImageView[]
}

export interface SessionHistory {
  session: SessionView
  steps: StepView[]
}

export interface QuotaWindow {
  name: string
  // Between 0 and 1.
  utilization: number
  // When the window starts again: an ISO time, or the words of a tool that only writes it for people.
  resets?: string
  // When the utilization was read.
  readAt?: string
  // Quota group inside the provider, when some of its models have a limit of their own.
  group?: string
}

export interface ProviderQuota {
  // The name to show.
  provider: string
  windows: QuotaWindow[]
  // The last read gave no answer, so the windows are older ones or missing.
  isFailed: boolean
}

// A new task has no agent yet. A waiting one has, and starts by itself as soon as it can.
export type TaskState = 'new' | 'waiting' | 'running' | 'done' | 'failed' | 'stopped'

// State of a task delegated to another project's orchestrator.
export type DelegationState = 'running' | 'waiting' | 'done' | 'failed' | 'stopped'

export interface DelegationSource {
  // List (project) of the sending orchestrator.
  listId: number
  // Source task card in the sending project.
  cardId: number
}

// A task this orchestrator delegated to another project's orchestrator.
export interface DelegatedTaskView {
  // Card created in the target project.
  cardId: number
  // Target project (list).
  listId: number
  // Source task card in this project.
  fromCardId: number
  state: DelegationState
}

// A card the user gave to the orchestrator of its project.
export interface TaskView {
  cardId: number
  state: TaskState
  // The agent the orchestrator chose. Null while the task is new.
  agentId: string | null
  // Cards that have to be done before this one starts.
  waitsFor: number[]
  // Set when another project's orchestrator delegated this task.
  delegatedFrom?: DelegationSource
}

// The orchestrator of a project while it has tasks.
export interface Orchestration {
  listId: number
  // The card that holds the session of the orchestrator.
  cardId: number
  // False while it waits for its agents or for the user.
  isBusy: boolean
  tasks: TaskView[]
  delegations: DelegatedTaskView[]
}

// What is known about the project a list is named after.
export interface ListContext {
  // Folder with the notes, such as "Projects/Universal3D". Null when there are none.
  source: string | null
  // Folder with the code, when the notes name it.
  projectFolder: string | null
  // Folder the notes name that can not be reached now, such as on a disk that is not connected.
  missingFolder: string | null
  // Where cards of the list without a folder of their own work: the code folder, else the folder of the notes. Null when
  // each of them gets an empty folder.
  folder: string | null
}

export interface BoardList {
  id: number
  name: string
  color: ListColor | null
  // Not shown on the board.
  isHidden: boolean
  context: ListContext
}

export interface AgentInfo {
  id: string
  name: string
  provider: string
  color: string
  efforts?: Effort[]
  quotaGroup?: string
}

export type SkillScope = 'global' | 'notes' | 'project'

export interface SkillInfo {
  name: string
  description: string
  scope: SkillScope
  // Name of the project or notes folder, empty for global skills.
  source: string
  // Path to the SKILL.md file, shortened with ~ for the home folder.
  path: string
}

export interface ProviderSkills {
  // The provider name to show, such as "Claude" or "Gemini".
  provider: string
  color: string
  skills: SkillInfo[]
}

// Unavailable when the app does not run as a packaged app.
export type UpdatePhase = 'unavailable' | 'idle' | 'building' | 'installing' | 'restarting' | 'failed'
export type UpdateFailure = 'build' | 'noApp' | 'busy' | 'install'

export interface UpdateState {
  phase: UpdatePhase
  failure: UpdateFailure | null
  // The end of what the build wrote.
  output: string
  // Folder the app is built from.
  source: string
}

// The phone that may use the board. It says all of this about itself, so it is only good to read.
export interface PairedDevice {
  name: string
  brand: string
  model: string
  androidVersion: string
  appVersion: string
  pairedAt: string
  lastConnectedAt: string
  address: string
}

export type RemoteProblem = 'portInUse' | 'failed'

// A network this computer is in now.
export interface NetworkView {
  // The hardware address of the router.
  id: string
  // The IP address of the router.
  router: string
  isTrusted: boolean
}

export interface TrustedNetwork {
  id: string
  // The IP address the router had when the user trusted the network. Only the id decides.
  router: string
  trustedAt: string
}

// The server for the phone.
export interface RemoteState {
  // What the user chose. It can be on and still have a problem.
  isEnabled: boolean
  // Whether agents may build and test for a message from the phone.
  allowsBuilds: boolean
  problem: RemoteProblem | null
  // The networks the computer is in. Empty while the server is off, and when no router can be identified.
  networks: NetworkView[]
  // The network the user should be asked about. Null when all are trusted or the user has already said no.
  networkToConfirm: NetworkView | null
  trustedNetworks: TrustedNetwork[]
  // Where the phone finds this computer, with the port. Empty while the server is off or in no trusted network.
  addresses: string[]
  // Until when a phone can be paired. Null when no code is open.
  pairingEndsAt: string | null
  device: PairedDevice | null
  isConnected: boolean
}

// Only for the window. The QR code holds a secret.
export interface PairingOffer {
  // One text per row, with "1" for every dark module.
  modules: string[]
  // The same as "pairingEndsAt" for as long as the code works.
  endsAt: string
}

export interface BoardSnapshot {
  update: UpdateState
  remote: RemoteState
  lists: BoardList[]
  agents: AgentInfo[]
  // Folders to choose from for code.
  projects: string[]
  // Projects with notes, as names for new lists.
  listNames: string[]
  cards: CardView[]
  orchestrations: Orchestration[]
  settings: Settings
}

export type BoardEvent =
  // All lists, from left to right.
  | { type: 'lists'; lists: BoardList[] }
  | { type: 'projects'; projects: string[]; listNames: string[] }
  | { type: 'card'; card: CardView }
  | { type: 'cardDeleted'; cardId: number }
  // The card as it is without the deleted session. Unlike "card", it leaves unsaved changes of the open card alone.
  | { type: 'sessionDeleted'; card: CardView; sessionId: number }
  // All decisions of the card that still wait for an answer.
  | { type: 'decisions'; cardId: number; decisions: Decision[] }
  // All attachments of the card.
  | { type: 'attachments'; cardId: number; attachments: AttachmentView[] }
  | { type: 'settings'; settings: Partial<Settings> }
  // All orchestrators that have tasks.
  | { type: 'orchestrations'; orchestrations: Orchestration[] }
  | { type: 'update'; update: UpdateState }
  | { type: 'remote'; remote: RemoteState }
  | { type: 'session'; session: SessionView }
  | { type: 'step'; step: StepView }
  | ({ type: 'quota' } & ProviderQuota)

export type BoardErrorCode =
  | 'invalidCard'
  | 'folderNotFound'
  | 'invalidList'
  | 'invalidFolderName'
  | 'folderNotCreated'
  | 'unknownList'
  | 'listNotEmpty'
  | 'unknownAgent'
  | 'contextTooLarge'
  | 'noProject'
  | 'invalidConnections'
  | 'cardRunning'
  | 'cardNotRunning'
  | 'cardWithOrchestrator'
  | 'sessionWithOrchestrator'
  | 'cardArchived'
  | 'noProjectFolder'
  | 'projectFolderMissing'
  | 'tooManyRunning'
  | 'folderBusy'
  | 'noConversation'
  | 'commandNotFound'
  | 'updateUnavailable'
  | 'updateSourceMissing'
  | 'updateFromBuild'
  | 'updateWhileBusy'
  | 'updating'
  | 'remoteOff'
  | 'remotePaired'
  | 'noTrustedNetwork'
  | 'networkGone'
  | 'attachmentTooLarge'
  | 'attachmentTypeNotAllowed'
  | 'attachmentNotFound'
  | 'attachmentFailed'
  // Only for a phone: the proposal it answers was answered already or does not exist any more.
  | 'approvalClosed'

// Errors lose their type on the way to the user interface, so results are sent as data.
export type Result<T> = { ok: true; value: T } | { ok: false; code?: BoardErrorCode; message: string }

// What the user interface can ask the main process to do.
export interface BoardApi {
  platform: string
  load(): Promise<Result<BoardSnapshot>>
  getSessions(cardId: number): Promise<Result<SessionHistory[]>>
  // With "createFolder", the list also gets a project folder with empty notes.
  addList(name: string, createFolder: boolean): Promise<Result<void>>
  renameList(listId: number, name: string): Promise<Result<void>>
  setListColor(listId: number, color: ListColor | null): Promise<Result<void>>
  setListHidden(listId: number, isHidden: boolean): Promise<Result<void>>
  moveList(listId: number, index: number): Promise<Result<void>>
  removeList(listId: number): Promise<Result<void>>
  create(listId: number, title: string): Promise<Result<void>>
  update(cardId: number, input: CardInput): Promise<Result<void>>
  // Changes only the texts of a card, never its folder. Null keeps a text as it is.
  editText(cardId: number, title: string | null, description: string | null): Promise<Result<void>>
  remove(cardId: number): Promise<Result<void>>
  // Deletes a session for good, with its steps and proposals. A card without a list goes with its last one.
  removeSession(sessionId: number): Promise<Result<void>>
  move(cardId: number, listId: number, index: number): Promise<Result<void>>
  setDone(cardId: number, isDone: boolean): Promise<Result<void>>
  // An archived card is done and out of the way, but keeps its sessions. It comes back to the end of its list.
  setArchived(cardId: number, isArchived: boolean): Promise<Result<void>>
  // Archives every card of the list that is done.
  archiveDone(listId: number): Promise<Result<void>>
  // The agent gets the note after the text of the card. It can be empty.
  start(cardId: number, agentId: string, note: string): Promise<Result<void>>
  // Starts a new session on another agent with a summary of the card's previous work. Stops a running agent first.
  handoff(cardId: number, agentId: string, note: string): Promise<Result<void>>
  // Gives the card to the orchestrator of its project, which chooses an agent for it and starts it.
  orchestrate(cardId: number, note: string): Promise<Result<void>>
  // Returns the id of the card that holds the session.
  startNew(input: SessionInput): Promise<Result<number>>
  // Adds a card with the prompt to a list and starts an agent on it. The phone starts new sessions this way, because
  // unlike startNew it can not name a folder or widen what the agent may access.
  startInList(listId: number, agentId: string, prompt: string): Promise<Result<void>>
  reply(cardId: number, text: string): Promise<Result<void>>
  stop(cardId: number): Promise<Result<void>>
  // Approving writes the decision to the notes of its project, or saves the connection. No agent starts.
  // Only a permission is different: its session goes on once the user has answered all of its requests.
  decide(decisionId: number, isApproved: boolean): Promise<Result<void>>
  // Allows a permission request and saves exactly it for every later session of the cards of the list.
  allowAlways(decisionId: number): Promise<Result<void>>
  removeAlways(listId: number, permission: PermissionRequest): Promise<Result<void>>
  pickFolder(): Promise<Result<string | null>>
  pickAttachments(cardId: number): Promise<Result<AttachmentView[]>>
  addAttachments(cardId: number, paths: string[]): Promise<Result<AttachmentView[]>>
  removeAttachment(attachmentId: number): Promise<Result<void>>
  openAttachment(attachmentId: number): Promise<Result<void>>
  getAttachmentThumbnail(attachmentId: number): Promise<Result<string | null>>
  getStepImage(cardId: number, imageId: string): Promise<Result<string | null>>
  openStepImage(cardId: number, imageId: string): Promise<Result<void>>
  getPathForFile(file: File): string
  // Running agents keep the permissions they were started with.
  setAppearance(appearance: Partial<AppearanceSettings>): Promise<Result<void>>
  setPermission(name: keyof Permissions, isOpen: boolean): Promise<Result<void>>
  setProjectPermission(listId: number, name: GitPermission, choice: PermissionChoice): Promise<Result<void>>
  setEffort(agentId: string, effort: Effort): Promise<Result<void>>
  setTool(server: string, tool: string, isOpen: boolean): Promise<Result<void>>
  setOrchestrator(listId: number, agentId: string): Promise<Result<void>>
  setMaxAgents(count: number): Promise<Result<void>>
  // Reads every quota that is not fresh, without running a model, and sends a quota event per provider.
  refreshQuotas(): Promise<Result<void>>
  // Reads all skills of every configured provider from disk.
  getSkills(): Promise<Result<ProviderSkills[]>>
  // Builds the app from its source, installs it and starts it again. Progress comes as update events.
  installUpdate(): Promise<Result<void>>
  // The server for the phone. Turning it off keeps the paired phone.
  setRemoteEnabled(isEnabled: boolean): Promise<Result<void>>
  setRemoteBuilds(isAllowed: boolean): Promise<Result<void>>
  // The server only runs in trusted networks. Only a network the computer is in can become one.
  trustNetwork(id: string): Promise<Result<void>>
  // Does not ask about the network again until the app restarts. Also ends the trust in it.
  distrustNetwork(id: string): Promise<Result<void>>
  // Refused while a phone is paired.
  openPairing(): Promise<Result<PairingOffer>>
  closePairing(): Promise<Result<void>>
  // Also ends the connection of the phone.
  unpair(): Promise<Result<void>>
  onEvent(listener: (event: BoardEvent) => void): () => void
}
