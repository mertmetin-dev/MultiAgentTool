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
  const servers = Object.entries(request.servers).map(([name, { allowedTools }]) =>
    `Of the MCP server ${name}, only these tools are open: ${allowedTools.join(', ') || 'none'}.`)
  return `${request.prompt}\n\n${[options.codeNote, ...notes, ...servers].filter(Boolean).join(' ')}`
}
