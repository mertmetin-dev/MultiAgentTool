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

// What a session that does not start from the board needs.
export interface SessionInput {
  agentId: string
  prompt: string
  folder: string | null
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

// A card the user gave to the orchestrator of its project.
export interface TaskView {
  cardId: number
  state: TaskState
  // The agent the orchestrator chose. Null while the task is new.
  agentId: string | null
  // Cards that have to be done before this one starts.
  waitsFor: number[]
}

// The orchestrator of a project while it has tasks.
export interface Orchestration {
  listId: number
  // The card that holds the session of the orchestrator.
  cardId: number
  // False while it waits for its agents or for the user.
  isBusy: boolean
  tasks: TaskView[]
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
  context: ListContext
}

export interface AgentInfo {
  id: string
  name: string
  provider: string
  color: string
  efforts?: Effort[]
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

export interface BoardSnapshot {
  update: UpdateState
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
  // All decisions of the card that still wait for an answer.
  | { type: 'decisions'; cardId: number; decisions: Decision[] }
  | { type: 'settings'; settings: Partial<Settings> }
  // All orchestrators that have tasks.
  | { type: 'orchestrations'; orchestrations: Orchestration[] }
  | { type: 'update'; update: UpdateState }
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
  moveList(listId: number, index: number): Promise<Result<void>>
  removeList(listId: number): Promise<Result<void>>
  create(listId: number, title: string): Promise<Result<void>>
  update(cardId: number, input: CardInput): Promise<Result<void>>
  remove(cardId: number): Promise<Result<void>>
  move(cardId: number, listId: number, index: number): Promise<Result<void>>
  setDone(cardId: number, isDone: boolean): Promise<Result<void>>
  // An archived card is done and out of the way, but keeps its sessions. It comes back to the end of its list.
  setArchived(cardId: number, isArchived: boolean): Promise<Result<void>>
  // Archives every card of the list that is done.
  archiveDone(listId: number): Promise<Result<void>>
  // The agent gets the note after the text of the card. It can be empty.
  start(cardId: number, agentId: string, note: string): Promise<Result<void>>
  // Gives the card to the orchestrator of its project, which chooses an agent for it and starts it.
  orchestrate(cardId: number, note: string): Promise<Result<void>>
  // Returns the id of the card that holds the session.
  startNew(input: SessionInput): Promise<Result<number>>
  reply(cardId: number, text: string): Promise<Result<void>>
  stop(cardId: number): Promise<Result<void>>
  // Approving writes the decision to the notes of its project, or saves the connection. No agent starts.
  // Only a permission is different: its session goes on once the user has answered all of its requests.
  decide(decisionId: number, isApproved: boolean): Promise<Result<void>>
  pickFolder(): Promise<Result<string | null>>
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
  // Builds the app from its source, installs it and starts it again. Progress comes as update events.
  installUpdate(): Promise<Result<void>>
  onEvent(listener: (event: BoardEvent) => void): () => void
}
