import type { PermissionRequest, Permissions } from '../../shared/types'
import type { PermissionRule, ProviderOptions } from './options'
import type { AgentRequest } from './provider'

// Only an agent with the whole project. One that shares it, reads all projects, or already has full access does not ask.
export function canAsk({
  writable, orchestratorTools, readable = [], agentsAccess = null
}: Pick<AgentRequest, 'writable' | 'orchestratorTools' | 'readable' | 'agentsAccess'>): boolean {
  return writable === null && orchestratorTools.length === 0 && readable.length === 0 && agentsAccess !== 'agentsFull'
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

  const artifactsNote = options.codePermissions?.publishArtifacts
    ? (request.permissions.publishArtifacts
        ? options.codePermissions.publishArtifacts.open.note
        : options.codePermissions.publishArtifacts.blocked.note)
    : ''

  if (request.agentsAccess === 'agentsFull' && options.agentsFullNote) {
    return `${request.prompt}\n\n${[options.agentsFullNote, artifactsNote].filter(Boolean).join(' ')}`
  }

  if (request.agentsAccess === 'agentsFiles' && options.agentsFilesNote) {
    const granted = request.granted?.length ? `The user also allowed you to ${request.granted.map(describePermission).join(', to ')}.` : ''
    const ask = canAsk(request) ? options.askNote : ''
    return `${request.prompt}\n\n${[options.agentsFilesNote, artifactsNote, granted, ask].filter(Boolean).join(' ')}`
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

function describeLimits({ writable, canBuild, isRemoteLimited }: AgentRequest): string[] {
  const remote = isRemoteLimited
    ? ['This message came from the phone of the user, so builds and tests are closed now, whatever is said above, and some ' +
        'git commands may be too. Do not ask to have them opened; say in your answer what is left to check.']
    : []
  if (writable === null) {
    return remote
  }

  const files = writable.length === 0
    ? 'In this session you can not change any file.'
    : `In this session you may only change these files and folders of the current folder: ${writable.join(', ')}. ` +
      'Other agents change the rest of the project at the same time, so leave everything else as it is. When the task needs ' +
      'a change somewhere else, do not work around it: do what you can and say exactly what is missing.'
  return isRemoteLimited ? [files, ...remote]
    : canBuild ? [files]
    : [files, 'Builds and tests are closed, because the work of other agents can be unfinished. They run when all of them are done.']
}
