import type { CardKind, McpServer, Permissions, QuotaWindow, StepKind, StepState } from '../../shared/types'
import type { ToolAccess } from '../board/boardTools'
import type { ProviderOptions } from './options'

// What an agent may use besides its own tools.
export interface AgentAccess {
  // MCP servers of the project, by name.
  servers: Record<string, McpServer>
  permissions: Permissions
}

export interface AgentRequest extends AgentAccess {
  model: string
  kind: CardKind
  prompt: string
  // Conversation to continue, or null to start a new one.
  externalId: string | null
  tools: ToolAccess
  // Empty folder for files the command-line tool needs. Removed when the agent ends.
  setupFolder: string
}

// Name of the tool server, as used in the permissions in agents.json.
export const TOOL_SERVER = 'multiagenttool'

export interface AgentProvider {
  // Whether agents can use the MCP servers of a project.
  supportsServers: boolean
  getArguments(request: AgentRequest, options: ProviderOptions): string[]
  // Files to write to the setup folder before the start, by their path.
  getSetupFiles?(request: AgentRequest): Record<string, string>
  getEnvironment?(request: AgentRequest): Record<string, string>
  // Text written to standard input, or null when the prompt is an argument.
  getInput(request: AgentRequest, options: ProviderOptions): string | null
  createParser(inputTokens: number, outputTokens: number): AgentStreamParser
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
  | { type: 'failed'; error: string }
  // All tools of an MCP server the agent reached, also those it may not use.
  | { type: 'serverTools'; server: string; tools: string[] }
  | { type: 'quota'; windows: QuotaWindow[] }
