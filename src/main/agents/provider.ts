import type { AgentsAccess, Effort, McpServer, PermissionRequest, Permissions, QuotaWindow, StepKind, StepState } from '../../shared/types'
import type { ToolAccess } from '../board/boardTools'
import type { ProviderOptions } from './options'

// What an agent may use besides its own tools.
export interface AgentAccess {
  // MCP servers of the project, by name.
  servers: Record<string, McpServer>
  // Tools of those servers that are not open, as far as they are known.
  closedTools: Record<string, string[]>
  permissions: Permissions
  // What the user allowed for this conversation only. What the settings close stays closed.
  granted?: PermissionRequest[]
  // Folders a session without a project or folder may read, search and inspect with git, but not change.
  readable?: string[]
  // Elevated access mode chosen in the desktop UI for a session in the main folder. Null for all other sessions.
  agentsAccess?: AgentsAccess | null
  // Card attachment folder the agent may only read, never change.
  attachmentFolder?: string | null
  // Files and folders the agent may change, relative to its folder. Null stands for the whole project.
  writable: string[] | null
  // Only matters when the agent may not change the whole project.
  canBuild: boolean
  // The message came from the phone, so nothing that runs code of the project is open.
  isRemoteLimited?: boolean
  // Tools of this app that only an orchestrator gets.
  orchestratorTools: string[]
}

export interface AgentRequest extends AgentAccess {
  model: string
  effort?: Effort | null
  prompt: string
  // Folder the agent works in.
  folder: string
  // Conversation to continue, or null to start a new one.
  externalId: string | null
  tools: ToolAccess
  // Empty folder for files the command-line tool needs. Removed when the agent ends.
  setupFolder: string
}

// Name of the tool server, as used in the permissions in agents.json.
export const TOOL_SERVER = 'multiagenttool'

export interface AgentProvider {
  getArguments(request: AgentRequest, options: ProviderOptions): string[]
  // Files to write to the setup folder before the start, by their path.
  getSetupFiles?(request: AgentRequest): Record<string, string>
  getEnvironment?(request: AgentRequest): Record<string, string>
  // Text written to standard input, or null when the prompt is an argument.
  getInput(request: AgentRequest, options: ProviderOptions): string | null
  // Finds out after the run which MCP servers were reached, when the output does not say it.
  readServers?(request: AgentRequest, startedAt: number): AgentUpdate[]
  createParser(inputTokens: number, outputTokens: number, closedTools: Record<string, string[]>): AgentStreamParser
  // A separate call that runs no model, for tools that leave the quota out of the output of a run.
  quota?: { args: string[]; parse(output: string): QuotaWindow[] }
}

export interface AgentStreamParser {
  parse(line: string): AgentUpdate[]
}

// Creates the step, or changes the given fields when the key already exists.
export interface StepUpdate {
  type: 'step'
  key: string
  kind?: StepKind
  state?: StepState
  parentKey?: string
  title?: string
  body?: string
  appendBody?: string
  output?: string
}

// What a line of tool output means for the session, independent of the provider.
export type AgentUpdate =
  | StepUpdate
  | { type: 'conversation'; externalId: string }
  // Totals for the whole session.
  | { type: 'tokens'; input: number; output: number }
  // With "missing", the run only ended because the agent has no permission for that.
  | { type: 'failed'; error: string; missing?: PermissionRequest }
  // All tools of an MCP server the agent reached, also those it may not use.
  | { type: 'serverTools'; server: string; tools: string[] }
  | { type: 'quota'; windows: QuotaWindow[] }
