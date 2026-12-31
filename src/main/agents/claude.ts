import type { McpServer, QuotaWindow } from '../../shared/types'
import { get, getList, getNumber, getText, isObject, toReadableText } from './json'
import type { ProviderOptions } from './options'
import { type AgentProvider, type AgentRequest, type AgentStreamParser, type AgentUpdate, TOOL_SERVER } from './provider'
import { addRules, getPermissionRules } from './rules'

const AGENT_TOOLS = ['Agent', 'Task']
const GIT_READ_COMMANDS = ['status', 'log', 'show']
// Only these exact forms, because "git diff" with paths can read files anywhere on the disk.
const GIT_DIFF_COMMANDS = ['diff', 'diff --stat', 'diff --cached', 'diff --cached --stat', 'diff HEAD', 'diff HEAD --stat']
// Also closes what the user's own settings may allow, because a session that only reads must not change anything.
const READ_DENIED = [
  'Bash(rm *)', 'Bash(rmdir *)',
  ...['add', 'commit', 'push'].flatMap((x) => [`Bash(git ${x} *)`, `Bash(git * ${x})`, `Bash(git * ${x} *)`]),
  // Git accepts shortened option names.
  'Bash(git * --ou*)', 'Bash(git * --ext*)',
  'Read(//**/.env)', 'Read(//**/.env.*)'
]
const UNSAFE_RULE_PATH = /[*?[\]{}()!,\\"$'`\p{Cc}]/u
const TOKEN_VARIABLE = 'MULTIAGENTTOOL_TOKEN'
const UNREACHABLE = ['failed', 'needs-auth']
const QUOTA_LINE = /^Current (session|week \(all models\)): (\d+)% used(?:.*resets (.+))?$/gm

// Runs the installed Claude Code command. The tool signs in on its own; this app never reads its login.
export const claudeProvider: AgentProvider = {
  getArguments: (request, options) => {
    // Without arguments of their own, the folders would be open for changes as well.
    const readable = options.readArgs ? (request.readable ?? []) : []
    const isFull = request.agentsAccess === 'agentsFull' && options.fullArgs !== undefined
    const attachmentFolder = request.attachmentFolder && !UNSAFE_RULE_PATH.test(request.attachmentFolder)
      ? request.attachmentFolder : null
    const baseArgs = isFull ? options.fullArgs! : readable.length > 0 ? options.readArgs! : options.codeArgs
    const permissionRules = isFull
      ? (options.codePermissions?.publishArtifacts
          ? [request.permissions.publishArtifacts
              ? options.codePermissions.publishArtifacts.open
              : options.codePermissions.publishArtifacts.blocked]
          : [])
      : getPermissionRules(request, options)
    return [
      '-p', '--model', request.model, ...(request.effort ? ['--effort', request.effort] : []), '--output-format', 'stream-json', '--verbose',
      '--forward-subagent-text', '--strict-mcp-config',
      // The token stays out of the arguments, because other programs can read those.
      '--mcp-config', JSON.stringify({
        mcpServers: {
          ...Object.fromEntries(Object.entries(request.servers).map(([name, server]) => [name, toConfig(server)])),
          [TOOL_SERVER]: { type: 'http', url: request.tools.url, headers: { Authorization: `Bearer \${${TOKEN_VARIABLE}}` } }
        }
      }),
      ...readable.flatMap((x) => ['--add-dir', x]),
      ...(attachmentFolder ? ['--add-dir', attachmentFolder] : []),
      ...getToolArguments(request, baseArgs),
      ...getReadPermissions(readable, options),
      ...permissionRules.flatMap(({ allow, deny }) => [
        ...(allow.length > 0 ? ['--allowedTools', allow.join(',')] : []),
        ...(deny.length > 0 ? ['--disallowedTools', deny.join(',')] : [])
      ]),
      ...getServerPermissions(request),
      ...getExtraSettings(request, attachmentFolder),
      ...getLimits(request, options),
      // With these options of git, reading commands write files or run programs.
      ...(request.isRemoteLimited ? ['--disallowedTools', ...options.limits.builds, 'Bash(git * --ou*)', 'Bash(git * --ext*)'] : []),
      ...(request.externalId === null ? [] : ['--resume', request.externalId])
    ]
  },
  // Without the variable the tool is missing with "-p". It is not documented, so an update of Claude Code can change that.
  getEnvironment: (request) => ({ [TOKEN_VARIABLE]: request.tools.token, ...(request.permissions.publishArtifacts && { CLAUDE_CODE_ARTIFACT: '1' }) }),
  getInput: addRules,
  createParser: (_input, _output, closedTools) => new ClaudeStreamParser(closedTools),
  quota: { args: ['-p', '/usage', '--output-format', 'json', '--no-session-persistence'], parse: parseUsage }
}

export class ClaudeStreamParser implements AgentStreamParser {
  // Sub-agents that keep running after their tool call has returned.
  private readonly backgroundAgents = new Set<string>()
  private readonly deniedCalls = new Set<string>()

  constructor(private readonly closedTools: Record<string, string[]> = {}) {}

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
        return sessionId === undefined ? [] : [{ type: 'conversation', externalId: sessionId }, ...parseServers(root), ...parseServerTools(root, this.closedTools)]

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

// The list after "--tools" names every built-in tool a session gets.
function getToolArguments({ permissions }: AgentRequest, args: string[]): string[] {
  return permissions.publishArtifacts ? args.map((x, index) => (args[index - 1] === '--tools' ? `${x},Artifact` : x)) : args
}

// Opens read-only git inspection on the allowed folders without opening arbitrary shell commands or file output flags.
function getReadPermissions(readable: string[], { limits }: ProviderOptions): string[] {
  if (readable.length === 0) {
    return []
  }

  const safe = readable.filter((x) => !UNSAFE_RULE_PATH.test(x))
  const allow = safe
    .flatMap((folder) => {
      const variants = /\s/.test(folder) ? [`"${folder}"`, `'${folder}'`] : [folder, `"${folder}"`]
      return variants.flatMap((target) => [
        ...GIT_READ_COMMANDS.map((command) => `Bash(git -C ${target} ${command} *)`),
        ...GIT_DIFF_COMMANDS.map((command) => `Bash(git -C ${target} ${command})`)
      ])
    })
  return [
    ...(allow.length > 0 ? ['--allowedTools', ...allow] : []),
    // The second slash marks a path that starts at the root of the disk.
    '--disallowedTools', ...READ_DENIED, ...limits.builds, ...safe.map((x) => `Edit(/${x}/**)`)
  ]
}

// Adds to the tools allowed in agents.json. Every other tool of the servers is refused. Naming the closed ones also
// keeps their descriptions, which can be longer than the task, out of the context.
function getServerPermissions({ servers, closedTools }: AgentRequest): string[] {
  const toNames = (name: string, tools: string[]) => tools.map((x) => `mcp__${name}__${x}`)
  const open = Object.entries(servers).flatMap(([name, { allowedTools }]) => toNames(name, allowedTools))
  const closed = Object.entries(closedTools).flatMap(([name, tools]) => toNames(name, tools))
  return [
    ...(open.length === 0 ? [] : ['--allowedTools', open.join(',')]),
    ...(closed.length === 0 ? [] : ['--disallowedTools', closed.join(',')])
  ]
}

// As settings, because a list in the arguments is split at commas. A rule without a wildcard opens exactly one command.
function getExtraSettings({ granted = [] }: AgentRequest, attachmentFolder: string | null): string[] {
  const allow = [
    ...granted.flatMap(({ action, target }) => {
      const tool = action === 'read' ? 'Read' : 'Edit'
      // The second slash marks a path that starts at the root of the disk.
      return action === 'command' ? [`Bash(${target})`] : [`${tool}(/${target})`, `${tool}(/${target}/**)`]
    }),
    ...(attachmentFolder ? [`Read(/${attachmentFolder}/**)`] : [])
  ]
  const deny = attachmentFolder ? [`Edit(/${attachmentFolder}/**)`, `Write(/${attachmentFolder}/**)`] : []
  if (allow.length === 0 && deny.length === 0) {
    return []
  }

  return ['--settings', JSON.stringify({
    permissions: {
      ...(allow.length > 0 && { allow }),
      ...(deny.length > 0 && { deny })
    }
  })]
}

// The mode in the arguments refuses every change that is not allowed here.
function getLimits({ writable, canBuild, orchestratorTools }: AgentRequest, { limits }: ProviderOptions): string[] {
  const tools = orchestratorTools.flatMap((x) => ['--allowedTools', `mcp__${TOOL_SERVER}__${x}`])
  return writable === null ? tools : [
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

// Claude does not list the closed tools, so they are added. Otherwise they would be forgotten and loaded again next time.
function parseServerTools(root: unknown, closedTools: Record<string, string[]>): AgentUpdate[] {
  const tools = getList(root, 'tools').map(String)
  return getList(root, 'mcp_servers')
    .filter((x) => getText(x, 'status') === 'connected' && getText(x, 'name') !== TOOL_SERVER)
    .map((x) => getText(x, 'name') ?? '')
    .map((server): AgentUpdate => {
      const prefix = `mcp__${server}__`
      const listed = tools.filter((x) => x.startsWith(prefix)).map((x) => x.slice(prefix.length))
      return { type: 'serverTools', server, tools: [...new Set([...listed, ...(closedTools[server] ?? [])])] }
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
          .map(([name, window]) => ({
            name, utilization: getNumber(window, 'utilization'),
            // In seconds.
            ...(getNumber(window, 'resetsAt') > 0 && { resets: new Date(getNumber(window, 'resetsAt') * 1000).toISOString() })
          }))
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
