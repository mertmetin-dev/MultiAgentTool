import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Permissions } from '../../shared/types'
import defaults from './agents.json'

export interface AgentDefinition {
  id: string
  name: string
  provider: string
  model: string
  // What the model is good for, so an orchestrator can choose.
  description?: string
}

export interface PermissionRule {
  // Permissions as the command-line tool writes them.
  allow: string[]
  deny: string[]
  // Added to codeNote.
  note: string
}

export interface ProviderOptions {
  // How the provider is shown on the board.
  name: string
  color: string
  // Folder inside the main folder with notes only for agents of this provider.
  folder: string
  command: string
  generalArgs: string[]
  codeArgs: string[]
  // Permissions for code cards, when the tool takes them as settings instead of arguments.
  codeRules?: Pick<PermissionRule, 'allow' | 'deny'>
  // What changes when an agent may not change the whole project.
  limits: {
    args: string[]
    // Denied as well, because a build needs the finished work of all agents.
    builds: string[]
  }
  // Added to the prompt of code cards, for limits the tool does not explain to the agent itself.
  codeNote?: string
  // How to open and block what the user can choose in the settings. Without it, everything has to be blocked above.
  codePermissions?: Record<keyof Permissions, { open: PermissionRule; blocked: PermissionRule }>
}

export interface AgentOptions {
  // Agents the user starts. Those of an orchestrator are counted separately.
  maxParallel: number
  // Used until the user chooses something else in the settings.
  orchestrator: { agent: string; maxAgents: number }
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
  return existsSync(customFile) ? { ...defaults, ...(JSON.parse(readFileSync(customFile, 'utf8')) as AgentOptions) } : defaults
}
