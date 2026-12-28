import type { Permissions } from '../../shared/types'
import type { PermissionRule, ProviderOptions } from './options'
import type { AgentRequest } from './provider'

// What the settings open and block for this run. Empty for general cards, which have no tools that could be opened.
export function getPermissionRules({ kind, permissions }: AgentRequest, { codePermissions }: ProviderOptions): PermissionRule[] {
  return kind === 'code' && codePermissions
    ? Object.entries(codePermissions).map(([name, rules]) => (permissions[name as keyof Permissions] ? rules.open : rules.blocked))
    : []
}

// Adds to the prompt what the agent may do, so it does not lose time with calls that are refused.
// Sent with every message, because the settings can change between two messages.
export function addRules(request: AgentRequest, options: ProviderOptions): string {
  if (request.kind !== 'code' || !options.codeNote) {
    return request.prompt
  }

  const notes = getPermissionRules(request, options).map((x) => x.note)
  const limits = describeLimits(request)
  const servers = Object.entries(request.servers).map(([name, { allowedTools }]) =>
    `Of the MCP server ${name}, only these tools are open: ${allowedTools.join(', ') || 'none'}.`)
  return `${request.prompt}\n\n${[options.codeNote, ...notes, ...limits, ...servers].filter(Boolean).join(' ')}`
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
