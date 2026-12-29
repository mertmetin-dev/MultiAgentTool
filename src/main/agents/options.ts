import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Effort, Permissions } from '../../shared/types'
import defaults from './agents.json'

export interface AgentDefinition {
  id: string
  name: string
  provider: string
  model: string
  efforts?: Effort[]
  defaultEffort?: Effort
  // What the model is good for, so an orchestrator can choose.
  description?: string
  // An orchestrator has to say why it takes this model, because it uses much of the quota.
  needsReason?: boolean
}

export interface PermissionRule {
  // Permissions as the command-line tool writes them.
  allow: string[]
  deny: string[]
  // Added to codeNote.
  note: string
}

export interface PermissionChange {
  open: PermissionRule
  blocked: PermissionRule
}

export interface ProviderOptions {
  // How the provider is shown on the board.
  name: string
  color: string
  // Folder inside the main folder with notes only for agents of this provider.
  folder: string
  command: string
  codeArgs: string[]
  // Arguments instead of codeArgs for a session that may read the notes and the projects. They must not open changes
  // there.
  readArgs?: string[]
  // Permissions for such a session, when the tool takes them as settings. Used instead of codeRules.
  readRules?: Pick<PermissionRule, 'allow' | 'deny'>
  // Permissions for agents, when the tool takes them as settings instead of arguments.
  codeRules?: Pick<PermissionRule, 'allow' | 'deny'>
  // What changes when an agent may not change the whole project.
  limits: {
    args: string[]
    // Denied as well, because a build needs the finished work of all agents.
    builds: string[]
  }
  // Added to the prompt instead of codeNote when a session may read the notes and the projects.
  readNote?: string
  // Added to the prompt, for limits the tool does not explain to the agent itself.
  codeNote?: string
  // Added after codeNote when the agent can ask the user for more.
  askNote?: string
  // True when an allowed command is also open with anything written after it.
  matchesCommandStart?: boolean
  // How to open and block what the user can choose in the settings. Without it, everything has to be blocked above.
  // A provider without a tool for publishing leaves that one out.
  codePermissions?: Record<Exclude<keyof Permissions, 'publishArtifacts'>, PermissionChange> & { publishArtifacts?: PermissionChange }
}

export interface AgentOptions {
  // Agents the user starts. Those of an orchestrator are counted separately.
  maxParallel: number
  // Used until the user chooses something else in the settings.
  // With less than minQuota (between 0 and 1) left at a provider, an orchestrator starts none of its agents.
  orchestrator: { agent: string; maxAgents: number; minQuota?: number }
  mainFolder: string
  // Folder inside the main folder with one folder per project. All providers share it.
  projectsFolder: string
  // Folders whose subfolders are offered as projects for code.
  codeFolders?: string[]
  // Files with notes that agents get to read, in this order.
  contextFiles: string[]
  list: AgentDefinition[]
  providers: Record<string, ProviderOptions>
}

// Uses the built-in agents.json unless the data folder has its own copy.
export function loadAgentOptions(dataFolder: string): AgentOptions {
  const customFile = join(dataFolder, 'agents.json')
  return existsSync(customFile) ? { ...(defaults as AgentOptions), ...(JSON.parse(readFileSync(customFile, 'utf8')) as AgentOptions) } : (defaults as AgentOptions)
}
