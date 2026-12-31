import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { McpServer, QuotaWindow, StepState } from '../../shared/types'
import { isSameOrInside } from '../board/appFolders'
import { get, getList, getNumber, getText, toReadableText } from './json'
import type { ProviderOptions } from './options'
import { type AgentProvider, type AgentRequest, type AgentStreamParser, type AgentUpdate, TOOL_SERVER } from './provider'
import { addRules, getPermissionRules } from './rules'

// The tool writes a file per MCP tool here, again in every run, for every server it reached.
const REACHED_SERVERS = join(homedir(), '.gemini', 'antigravity-cli', 'mcp')

// The quotas of the Antigravity subscription, with the names Claude uses for the same windows.
// Claude 5.5 models ("3p") have a quota group of their own, separate from the Gemini models.
const QUOTA_WINDOWS: Record<string, { name: string; group?: string } | undefined> = {
  'gemini-5h': { name: 'five_hour' },
  'gemini-weekly': { name: 'seven_day' },
  '3p-5h': { name: 'five_hour', group: 'claude' },
  '3p-weekly': { name: 'seven_day', group: 'claude' }
}
const EFFORT_SUFFIX = /-(low|medium|high|xhigh|max)$/
// Rules match the start of a command only, so anything may follow. With "--output" these could write any file.
const GIT_CLOSED_COMMANDS = ['diff', 'log', 'show', 'add', 'commit', 'push']
const UNSAFE_RULE_PATH = /[*?[\]{}()!,\\"$'`\p{Cc}]/u

// Runs the installed Antigravity CLI. The tool signs in on its own; this app never reads its login.
export const antigravityProvider: AgentProvider = {
  getArguments: (request, options) => {
    // A folder that can not be named in a rule could not be protected from changes, so it is left out.
    const readable = options.readRules ? (request.readable ?? []).filter((x) => !/[()\p{Cc}]/u.test(x)) : []
    const isFull = request.agentsAccess === 'agentsFull' && options.fullArgs !== undefined
    const attachmentFolder = request.attachmentFolder && !/[()\p{Cc}]/u.test(request.attachmentFolder)
      ? request.attachmentFolder : null
    return [
      '-p', addRules(request, options),
      '--model', getModel(request), '--output-format', 'stream-json', '--disable-slash-commands',
      // Without a shared server, ending the process also ends the agent.
      '--no-server',
      // Tool servers can only be given in a file. A folder of its own keeps that file out of the user's project.
      '--add-dir', request.setupFolder,
      ...readable.flatMap((x) => ['--add-dir', x]),
      ...(attachmentFolder ? ['--add-dir', attachmentFolder] : []),
      ...(isFull ? options.fullArgs! : [
        ...options.codeArgs,
        ...(readable.length > 0 ? ['--settings', getReadSettings(readable, options, attachmentFolder)]
          : options.codeRules ? ['--settings', getSettings(request, options, attachmentFolder)] : [])
      ]),
      ...(request.externalId === null ? [] : ['--conversation', request.externalId])
    ]
  },
  getSetupFiles: ({ tools, servers }) => ({
    '.agents/mcp_config.json': JSON.stringify({
      mcpServers: {
        ...Object.fromEntries(Object.entries(servers).map(([name, server]) => [name, toConfig(server)])),
        [TOOL_SERVER]: { serverUrl: tools.url, headers: { Authorization: `Bearer ${tools.token}` } }
      }
    })
  }),
  getInput: () => null,
  readServers: ({ servers }, startedAt) => readServers(REACHED_SERVERS, Object.keys(servers), startedAt),
  createParser: (inputTokens, outputTokens) => new AntigravityStreamParser(inputTokens, outputTokens),
  quota: { args: ['-p', '/usage', '--output-format', 'json', '--no-server'], parse: parseQuota }
}

// A tool that is denied by name only fails. Any other tool without permission would end the session without an answer.
function getSettings(request: AgentRequest, options: ProviderOptions, attachmentFolder: string | null): string {
  const toRules = (name: string, tools: string[]) => tools.map((x) => `mcp(${name}/${x})`)
  const rules = getPermissionRules(request, options)
  return JSON.stringify({
    permissions: {
      allow: [
        ...options.codeRules!.allow, ...rules.flatMap((x) => x.allow), ...toRules(TOOL_SERVER, request.orchestratorTools),
        ...Object.entries(request.servers).flatMap(([name, x]) => toRules(name, x.allowedTools)),
        ...(request.granted ?? []).map(({ action, target }) => `${action === 'command' ? action : `${action}_file`}(${target})`),
        ...(attachmentFolder ? [`read_file(${attachmentFolder})`] : [])
      ],
      deny: [
        ...options.codeRules!.deny, ...rules.flatMap((x) => x.deny), ...getLimits(request, options),
        ...(request.isRemoteLimited ? getRemoteLimits(request, options) : []),
        ...Object.entries(request.closedTools).flatMap(([name, x]) => toRules(name, x)),
        ...(attachmentFolder ? [`write_file(${attachmentFolder})`] : [])
      ]
    }
  })
}

function getReadSettings(readable: string[], options: ProviderOptions, attachmentFolder: string | null): string {
  const safeGit = readable.filter((x) => !UNSAFE_RULE_PATH.test(x))
  const quote = (path: string) => (/\s/.test(path) ? `"${path}"` : path)
  return JSON.stringify({
    permissions: {
      allow: [
        ...options.readRules!.allow,
        ...readable.map((x) => `read_file(${x})`),
        ...(attachmentFolder ? [`read_file(${attachmentFolder})`] : []),
        ...safeGit.map((x) => `command(git -C ${quote(x)} status)`)
      ],
      deny: [
        ...options.readRules!.deny,
        ...readable.map((x) => `write_file(${x})`),
        ...(attachmentFolder ? [`write_file(${attachmentFolder})`] : []),
        ...safeGit.flatMap((x) => GIT_CLOSED_COMMANDS.map((command) => `command(git -C ${quote(x)} ${command})`)),
        ...options.limits.builds
      ]
    }
  })
}

// The tool can not be told to change only certain files, but it keeps away from everything that is denied by name.
// So an agent can still add a file in a new place, but not change what is there.
function getLimits({ folder, writable, canBuild }: AgentRequest, { limits }: ProviderOptions): string[] {
  if (writable === null) {
    return []
  }

  const files = writable.length === 0 ? ['*'] : getOthers(folder, writable.map((x) => join(folder, x)))
  return [...files.map((x) => `write_file(${x})`), ...(canBuild ? [] : limits.builds)]
}

// Rules match the start of a command only, so the reading git commands are closed as a whole: with "--output" they
// write any file. The folder of git holds programs that other git commands run.
function getRemoteLimits({ folder }: AgentRequest, { limits }: ProviderOptions): string[] {
  return [...limits.builds, 'command(git diff)', 'command(git log)', 'command(git show)', `write_file(${join(folder, '.git')})`]
}

// Everything in the folder that is not on the way to one of the paths.
function getOthers(folder: string, paths: string[]): string[] {
  return readdirSync(folder).map((x) => join(folder, x)).flatMap((path) =>
    paths.some((x) => isSameOrInside(path, x)) ? []
      : paths.some((x) => isSameOrInside(x, path)) && existsSync(path) && statSync(path).isDirectory() ? getOthers(path, paths)
        : [path])
}

// The tool does not fill in environment variables itself. The file is private and removed after the run.
function toConfig({ command, args = [], env = {}, url, headers = {} }: McpServer): object {
  const fill = (text: string) => text.replace(/\$\{(\w+)\}/g, (whole, name: string) => process.env[name] ?? whole)
  const fillAll = (values: Record<string, string>) => Object.fromEntries(Object.entries(values).map(([name, x]) => [name, fill(x)]))
  return url
    ? { serverUrl: fill(url), headers: fillAll(headers) }
    : { command: fill(command ?? ''), args: args.map(fill), env: fillAll(env) }
}

// The output says nothing about servers. Says nothing either when not even the server of this app left files,
// because then they are somewhere else.
export function readServers(folder: string, names: string[], startedAt: number): AgentUpdate[] {
  const runId = randomUUID().slice(0, 8)
  return readTools(folder, TOOL_SERVER, startedAt).length === 0 ? [] : names.map((server): AgentUpdate => {
    const tools = readTools(folder, server, startedAt)
    return tools.length > 0
      ? { type: 'serverTools', server, tools }
      : { type: 'step', key: `${runId}:${server}`, kind: 'connection', state: 'failed', title: server, output: '' }
  })
}

function readTools(folder: string, server: string, startedAt: number): string[] {
  try {
    return readdirSync(join(folder, server))
      .filter((x) => x.endsWith('.json') && statSync(join(folder, server, x)).mtimeMs >= startedAt)
      .map((x) => x.slice(0, -'.json'.length))
      .sort()
  } catch {
    return []
  }
}

export class AntigravityStreamParser implements AgentStreamParser {
  // Step numbers can start again in a later run, so every run gets its own prefix.
  private readonly runId = randomUUID().slice(0, 8)
  private endsWithText = false
  // The command of the latest step, when that step ran one.
  private lastCommand: string | undefined
  private inputTokens: number
  private outputTokens: number

  constructor(inputTokens: number, outputTokens: number) {
    this.inputTokens = inputTokens
    this.outputTokens = outputTokens
  }

  parse(line: string): AgentUpdate[] {
    const root: unknown = JSON.parse(line)
    switch (getText(root, 'event')) {
      case 'init': {
        const id = getText(root, 'conversation_id')
        return id === undefined ? [] : [{ type: 'conversation', externalId: id }]
      }
      case 'step_update':
        return this.parseStep(get(root, 'step_update'))
      case 'result':
        return this.parseResult(get(root, 'result'))
      default:
        return []
    }
  }

  private parseStep(step: unknown): AgentUpdate[] {
    const updates: AgentUpdate[] = []
    const key = `${this.runId}:${getNumber(step, 'step_index')}`
    const error = getText(get(get(step, 'tool_info'), 'error'), 'message')
    const state = error?.startsWith('permission check failed') ? 'denied' : readState(getText(step, 'state'))
    const type = getText(step, 'step_type')
    const delta = getText(step, 'text_delta')

    this.endsWithText = type === 'agent_response' && (this.endsWithText || delta !== undefined)

    if (type === 'agent_response' && delta !== undefined) {
      // Responses that only call a tool have no text and are not worth a step.
      updates.push({ type: 'step', key, kind: 'text', state, appendBody: delta })
    } else if (type === 'tool') {
      const info = get(step, 'tool_info')
      const call = get(info, 'parameters')
      this.lastCommand = getText(call, 'CommandLine')
      // Tools of a server are wrapped in a tool of their own.
      const isServerTool = getText(step, 'tool_name') === 'call_mcp_tool'
      const parameters = (isServerTool ? get(call, 'Arguments') : undefined) ?? call
      updates.push({
        type: 'step', key, kind: 'tool', state,
        title: (isServerTool ? getText(call, 'ToolName') : undefined) ?? getText(step, 'tool_name'),
        body: parameters === undefined ? undefined : toReadableText(parameters),
        output: error ?? getText(info, 'output')
      })
    } else if (type === 'subagent') {
      // The CLI reports that a sub-agent started, but not the steps it takes.
      const agents = getList(get(step, 'subagent_info'), 'subagents')
      updates.push({
        type: 'step', key, kind: 'agent', state,
        title: agents.map((x) => getText(x, 'role') ?? getText(x, 'type_name')).join(', '),
        body: agents.map((x) => getText(x, 'initial_prompt')).join('\n\n')
      })
    }

    const usage = get(step, 'usage')
    if (state !== 'running' && usage !== undefined) {
      this.inputTokens += getNumber(usage, 'input_tokens')
      this.outputTokens += getNumber(usage, 'output_tokens')
      updates.push({ type: 'tokens', input: this.inputTokens, output: this.outputTokens })
    }

    return updates
  }

  private parseResult(result: unknown): AgentUpdate[] {
    const status = getText(result, 'status')
    if (status !== 'SUCCESS') {
      return [{ type: 'failed', error: getText(result, 'error') ?? `Antigravity ended with status ${status}` }]
    }

    // The CLI reports success even when a missing permission ended the run without an answer.
    const denied = new Set(getList(result, 'denied_actions').map((x) => getText(x, 'action')))
    return !this.endsWithText && denied.size > 0
      ? [{
          type: 'failed', error: `Stopped without an answer, because this permission is missing: ${[...denied].join(', ')}`,
          // The call that ended the run was the last one.
          ...(denied.has('command') && this.lastCommand && { missing: { action: 'command', target: this.lastCommand } })
        }]
      : []
  }
}

// The shape is not documented. The tool reports what is left per quota group.
function parseQuota(output: string): QuotaWindow[] {
  // Warnings can come before the JSON, and can have braces inside their lines.
  const root: unknown = JSON.parse(output.slice(Math.max(0, output.search(/^\{/m))))
  return getList(get(get(root, 'command'), 'data'), 'groups')
    .flatMap((group) => getList(group, 'buckets'))
    .flatMap((bucket) => {
      const resets = getText(bucket, 'reset_time')
      const target = QUOTA_WINDOWS[getText(bucket, 'id') ?? '']
      return target !== undefined && typeof get(bucket, 'remaining_fraction') === 'number'
        ? [{ ...target, utilization: 1 - getNumber(bucket, 'remaining_fraction'), ...(resets && { resets }) }]
        : []
    })
}

function readState(state: string | undefined): StepState {
  return state === 'ACTIVE' ? 'running' : state === 'ERROR' ? 'failed' : 'done'
}

// Antigravity names the effort at the end of the model name.
function getModel({ model, effort }: AgentRequest): string {
  return effort ? `${model.replace(EFFORT_SUFFIX, '')}-${effort}` : model
}
