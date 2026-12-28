import type { McpServer, QuotaWindow } from '../../shared/types'
import { get, getList, getNumber, getText, isObject, toReadableText } from './json'
import type { ProviderOptions } from './options'
import { type AgentProvider, type AgentRequest, type AgentStreamParser, type AgentUpdate, TOOL_SERVER } from './provider'
import { addRules, getPermissionRules } from './rules'

const AGENT_TOOLS = ['Agent', 'Task']
const TOKEN_VARIABLE = 'MULTIAGENTTOOL_TOKEN'
const UNREACHABLE = ['failed', 'needs-auth']
const QUOTA_LINE = /^Current (session|week \(all models\)): (\d+)% used(?:.*resets (.+))?$/gm

// Runs the installed Claude Code command. The tool signs in on its own; this app never reads its login.
export const claudeProvider: AgentProvider = {
  getArguments: (request, options) => [
    '-p', '--model', request.model, '--output-format', 'stream-json', '--verbose',
    '--forward-subagent-text', '--strict-mcp-config',
    // The token stays out of the arguments, because other programs can read those.
    '--mcp-config', JSON.stringify({
      mcpServers: {
        ...Object.fromEntries(Object.entries(request.servers).map(([name, server]) => [name, toConfig(server)])),
        [TOOL_SERVER]: { type: 'http', url: request.tools.url, headers: { Authorization: `Bearer \${${TOKEN_VARIABLE}}` } }
      }
    }),
    ...(request.kind === 'code' ? options.codeArgs : options.generalArgs),
    ...getPermissionRules(request, options).flatMap(({ allow, deny }) => [
      ...(allow.length > 0 ? ['--allowedTools', allow.join(',')] : []),
      ...(deny.length > 0 ? ['--disallowedTools', deny.join(',')] : [])
    ]),
    ...getServerPermissions(request.servers),
    ...getLimits(request, options),
    ...(request.externalId === null ? [] : ['--resume', request.externalId])
  ],
  getEnvironment: (request) => ({ [TOKEN_VARIABLE]: request.tools.token }),
  getInput: addRules,
  createParser: () => new ClaudeStreamParser(),
  quota: { args: ['-p', '/usage', '--output-format', 'json', '--no-session-persistence'], parse: parseUsage }
}

export class ClaudeStreamParser implements AgentStreamParser {
  // Sub-agents that keep running after their tool call has returned.
  private readonly backgroundAgents = new Set<string>()
  private readonly deniedCalls = new Set<string>()

  parse(line: string): AgentUpdate[] {
    const root: unknown = JSON.parse(line)
    switch (getText(root, 'type')) {
      case 'system':
        return this.parseSystem(root)
      case 'assistant':
        return parseAssistant(root)
      case 'user':
        return this.parseToolResults(root)
      case 'rate_limit_event':
        return parseQuota(root)
      case 'result':
        return parseResult(root)
      default:
        return []
    }
  }

  private parseSystem(root: unknown): AgentUpdate[] {
    const sessionId = getText(root, 'session_id')
    const toolUseId = getText(root, 'tool_use_id')

    switch (getText(root, 'subtype')) {
      case 'init':
        return sessionId === undefined ? [] : [{ type: 'conversation', externalId: sessionId }, ...parseServers(root), ...parseServerTools(root)]

      // Comes before the result of the call, which looks like any other error.
      case 'permission_denied':
        if (toolUseId !== undefined) {
          this.deniedCalls.add(toolUseId)
        }
        return []

      case 'task_started':
        if (toolUseId !== undefined && get(root, 'is_backgrounded') === true) {
          this.backgroundAgents.add(toolUseId)
        }
        return []

      case 'task_notification':
        return toolUseId !== undefined && this.backgroundAgents.delete(toolUseId)
          ? [{
              type: 'step',
              key: toolUseId,
              state: getText(root, 'status') === 'completed' ? 'done' : 'failed',
              output: getText(root, 'summary')
            }]
          : []

      default:
        return []
    }
  }

  private parseToolResults(root: unknown): AgentUpdate[] {
    return getList(get(root, 'message'), 'content').flatMap((block): AgentUpdate[] => {
      const id = getText(block, 'tool_use_id')
      return getText(block, 'type') !== 'tool_result' || id === undefined || this.backgroundAgents.has(id)
        ? []
        : [{
            type: 'step',
            key: id,
            state: this.deniedCalls.has(id) ? 'denied' : get(block, 'is_error') === true ? 'failed' : 'done',
            output: readContent(get(block, 'content'))
          }]
    })
  }
}

function toConfig({ allowedTools: _, ...server }: McpServer): object {
  return { type: server.url ? 'http' : 'stdio', ...server }
}

// Adds to the tools allowed in agents.json. Every other tool of the servers is refused.
function getServerPermissions(servers: Record<string, McpServer>): string[] {
  const tools = Object.entries(servers).flatMap(([name, { allowedTools }]) => allowedTools.map((x) => `mcp__${name}__${x}`))
  return tools.length === 0 ? [] : ['--allowedTools', tools.join(',')]
}

// The mode in the arguments refuses every change that is not allowed here.
function getLimits({ kind, writable, canBuild, orchestratorTools }: AgentRequest, { limits }: ProviderOptions): string[] {
  const tools = orchestratorTools.flatMap((x) => ['--allowedTools', `mcp__${TOOL_SERVER}__${x}`])
  return kind !== 'code' || writable === null ? tools : [
    ...tools, ...limits.args,
    // The path can be a file or a folder. It starts at the folder of the agent.
    ...writable.flatMap((x) => ['--allowedTools', `Edit(/${x})`, `Edit(/${x}/**)`]),
    ...(canBuild ? [] : ['--disallowedTools', ...limits.builds])
  ]
}

// The agent goes on without a server it can not reach, so the user has to see that.
function parseServers(root: unknown): AgentUpdate[] {
  return getList(root, 'mcp_servers')
    .filter((x) => UNREACHABLE.includes(getText(x, 'status') ?? ''))
    .map((x): AgentUpdate => ({
      type: 'step', key: `${getText(root, 'uuid')}:${getText(x, 'name')}`, kind: 'connection', state: 'failed',
      title: getText(x, 'name') ?? '', output: getText(x, 'status')
    }))
}

function parseServerTools(root: unknown): AgentUpdate[] {
  const tools = getList(root, 'tools').map(String)
  return getList(root, 'mcp_servers')
    .filter((x) => getText(x, 'status') === 'connected' && getText(x, 'name') !== TOOL_SERVER)
    .map((x) => getText(x, 'name') ?? '')
    .map((server): AgentUpdate => {
      const prefix = `mcp__${server}__`
      return { type: 'serverTools', server, tools: tools.filter((x) => x.startsWith(prefix)).map((x) => x.slice(prefix.length)) }
    })
}

function parseAssistant(root: unknown): AgentUpdate[] {
  const parentKey = getText(root, 'parent_tool_use_id')

  return getList(get(root, 'message'), 'content').flatMap((block, index): AgentUpdate[] => {
    const type = getText(block, 'type')

    if (type === 'text' || type === 'thinking') {
      const body = getText(block, type)
      return body?.trim()
        ? [{ type: 'step', key: `${getText(root, 'uuid')}:${index}`, kind: type, state: 'done', parentKey, body }]
        : []
    }

    const id = getText(block, 'id')
    if (type !== 'tool_use' || id === undefined) {
      return []
    }

    const name = getText(block, 'name') ?? ''
    const input = get(block, 'input')
    return [
      AGENT_TOOLS.includes(name)
        ? {
            type: 'step', key: id, kind: 'agent', state: 'running', parentKey,
            title: getText(input, 'description') ?? name, body: getText(input, 'prompt')
          }
        : { type: 'step', key: id, kind: 'tool', state: 'running', parentKey, title: name, body: toReadableText(input) }
    ]
  })
}

function readContent(content: unknown): string {
  return Array.isArray(content)
    ? content.map((x) => getText(x, 'text') ?? `[${getText(x, 'type')}]`).join('\n')
    : toReadableText(content)
}

function parseQuota(root: unknown): AgentUpdate[] {
  const windows = get(get(root, 'rate_limit_info'), 'unifiedWindows')
  return isObject(windows)
    ? [{
        type: 'quota',
        windows: Object.entries(windows)
          .filter(([, window]) => typeof get(window, 'utilization') === 'number')
          .map(([name, window]) => ({ name, utilization: getNumber(window, 'utilization') }))
      }]
    : []
}

// Written for people, so a changed text only means that nothing is known.
function parseUsage(output: string): QuotaWindow[] {
  const text = getText(JSON.parse(output), 'result') ?? ''
  return [...text.matchAll(QUOTA_LINE)].map(([, window, percent, resets]) => ({
    name: window === 'session' ? 'five_hour' : 'seven_day', utilization: Number(percent) / 100, ...(resets && { resets })
  }))
}

// One run can report several results, because a finished background agent starts a new turn.
function parseResult(root: unknown): AgentUpdate[] {
  const updates: AgentUpdate[] = []

  // The usage per model covers the whole session, including sub-agents and earlier runs.
  const models = get(root, 'modelUsage')
  if (isObject(models)) {
    const usages = Object.values(models)
    const sum = (name: string) => usages.reduce<number>((total, x) => total + getNumber(x, name), 0)
    updates.push({
      type: 'tokens',
      input: sum('inputTokens') + sum('cacheCreationInputTokens'),
      output: sum('outputTokens')
    })
  }

  if (get(root, 'is_error') === true) {
    updates.push({ type: 'failed', error: getText(root, 'result') ?? getText(root, 'subtype') ?? 'Unknown error' })
  }

  return updates
}
