import { randomUUID } from 'node:crypto'
import type { StepState } from '../../shared/types'
import { get, getList, getNumber, getText, toReadableText } from './json'
import { type AgentProvider, type AgentStreamParser, type AgentUpdate, TOOL_SERVER } from './provider'

// Runs the installed Antigravity CLI. The tool signs in on its own; this app never reads its login.
export const antigravityProvider: AgentProvider = {
  supportsServers: false,
  getArguments: (request, options) => [
    '-p', request.kind === 'code' && options.codeNote ? `${request.prompt}\n\n${options.codeNote}` : request.prompt,
    '--model', request.model, '--output-format', 'stream-json', '--disable-slash-commands',
    // Without a shared server, ending the process also ends the agent.
    '--no-server',
    // Tool servers can only be given in a file. A folder of its own keeps that file out of the user's project.
    '--add-dir', request.setupFolder,
    ...(request.kind === 'code' ? options.codeArgs : options.generalArgs),
    ...(request.externalId === null ? [] : ['--conversation', request.externalId])
  ],
  getSetupFiles: ({ tools }) => ({
    '.agents/mcp_config.json': JSON.stringify({
      mcpServers: { [TOOL_SERVER]: { serverUrl: tools.url, headers: { Authorization: `Bearer ${tools.token}` } } }
    })
  }),
  getInput: () => null,
  createParser: (inputTokens, outputTokens) => new AntigravityStreamParser(inputTokens, outputTokens)
}

export class AntigravityStreamParser implements AgentStreamParser {
  // Step numbers can start again in a later run, so every run gets its own prefix.
  private readonly runId = randomUUID().slice(0, 8)
  private endsWithText = false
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
    const state = readState(getText(step, 'state'))
    const type = getText(step, 'step_type')
    const delta = getText(step, 'text_delta')

    this.endsWithText = type === 'agent_response' && (this.endsWithText || delta !== undefined)

    if (type === 'agent_response' && delta !== undefined) {
      // Responses that only call a tool have no text and are not worth a step.
      updates.push({ type: 'step', key, kind: 'text', state, appendBody: delta })
    } else if (type === 'tool') {
      const info = get(step, 'tool_info')
      const call = get(info, 'parameters')
      // Tools of a server are wrapped in a tool of their own.
      const isServerTool = getText(step, 'tool_name') === 'call_mcp_tool'
      const parameters = (isServerTool ? get(call, 'Arguments') : undefined) ?? call
      updates.push({
        type: 'step', key, kind: 'tool', state,
        title: (isServerTool ? getText(call, 'ToolName') : undefined) ?? getText(step, 'tool_name'),
        body: parameters === undefined ? undefined : toReadableText(parameters),
        output: getText(get(info, 'error'), 'message') ?? getText(info, 'output')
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
      ? [{ type: 'failed', error: `Stopped without an answer, because this permission is missing: ${[...denied].join(', ')}` }]
      : []
  }
}

function readState(state: string | undefined): StepState {
  return state === 'ACTIVE' ? 'running' : state === 'ERROR' ? 'failed' : 'done'
}
