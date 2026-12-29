import type { PermissionRequest, Permissions } from '../../shared/types'
import type { PermissionRule, ProviderOptions } from './options'
import type { AgentRequest } from './provider'

// Only an agent with the whole project. One that shares it, or reads all projects, was limited on purpose.
export function canAsk({ writable, orchestratorTools, readable = [] }: Pick<AgentRequest, 'writable' | 'orchestratorTools' | 'readable'>): boolean {
  return writable === null && orchestratorTools.length === 0 && readable.length === 0
}

export function describePermission({ action, target }: PermissionRequest): string {
  return action === 'command' ? `run the command \`${target}\`` : `${action === 'read' ? 'read' : 'change'} ${target}`
}

// What the settings open and block for this run.
export function getPermissionRules({ permissions }: AgentRequest, { codePermissions }: ProviderOptions): PermissionRule[] {
  return codePermissions
    ? Object.entries(codePermissions).map(([name, rules]) => (permissions[name as keyof Permissions] ? rules.open : rules.blocked))
    : []
}

// Adds to the prompt what the agent may do, so it does not lose time with calls that are refused.
// Sent with every message, because the settings can change between two messages.
export function addRules(request: AgentRequest, options: ProviderOptions): string {
  if ((request.readable?.length ?? 0) > 0) {
    return options.readNote ? `${request.prompt}\n\n${options.readNote}` : request.prompt
  }

  if (!options.codeNote) {
    return request.prompt
  }

  const notes = getPermissionRules(request, options).map((x) => x.note)
  const limits = describeLimits(request)
  const servers = Object.entries(request.servers).map(([name, { allowedTools }]) =>
    `Of the MCP server ${name}, only these tools are open: ${allowedTools.join(', ') || 'none'}.`)
  const granted = request.granted?.length ? `The user also allowed you to ${request.granted.map(describePermission).join(', to ')}.` : ''
  const ask = canAsk(request) ? options.askNote : ''
  return `${request.prompt}\n\n${[options.codeNote, ...notes, ...limits, ...servers, granted, ask].filter(Boolean).join(' ')}`
}

function describeLimits({ writable, canBuild }: AgentRequest): string[] {
  if (writable === null) {
    return []
  }

  const files = writable.length === 0
    ? 'In this session you can not change any file.'
    : `In this session you may only change these files and folders of the current folder: ${writable.join(', ')}. ` +
      'Other agents change the rest of the project at the same time, so leave everything else as it is. When the task needs ' +
      'a change somewhere else, do not work around it: do what you can and say exactly what is missing.'
  return canBuild
    ? [files]
    : [files, 'Builds and tests are closed, because the work of other agents can be unfinished. They run when all of them are done.']
}
