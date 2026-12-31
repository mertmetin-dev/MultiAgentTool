import type { PermissionRequest, SessionHistory, StepView } from '../../shared/types'

export const MAX_HANDOFF_CHARS = 16_000
const MAX_MESSAGE_CHARS = 4_000
const MAX_TOOL_BODY_CHARS = 180
const MAX_TOOL_OUTPUT_CHARS = 240
const MAX_SESSIONS = 3

const CONTINUE_NOTE =
  'Check the working folder (for example git status, git diff, and existing files) to see what is already changed or left unfinished, and continue from where the previous agent stopped. Do not repeat work that is already done.'

// Builds a bounded summary of earlier sessions on the card so a new agent can continue seamlessly.
export function buildHandoffContext(
  history: SessionHistory[],
  maxChars = MAX_HANDOFF_CHARS,
  continueNote = CONTINUE_NOTE
): string | null {
  if (history.length === 0) {
    return null
  }

  const recent = history.slice(-MAX_SESSIONS)
  const latest = recent.at(-1)!
  const headerLines = [
    'Handoff from a previous session on this card:',
    `- Previous agent: ${latest.session.agentName}`,
    `- Session ended as: ${describeOutcome(latest.session.state, latest.session.error)}`,
    '',
    continueNote
  ]
  const header = headerLines.join('\n')
  const budget = maxChars - header.length - 2
  if (budget <= 0) {
    return header.slice(0, maxChars)
  }

  const entries = collectEntries(recent)
  if (entries.length === 0) {
    return header
  }

  const kept: string[] = []
  let used = 0
  let omitted = 0

  // Keep newest entries first so the latest user messages, tool actions, and final answer are preserved.
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]
    const added = entry.length + (kept.length > 0 ? 1 : 0)
    if (used + added <= budget) {
      kept.push(entry)
      used += added
    } else if (kept.length === 0) {
      kept.push(shortenMiddle(entry, budget))
      used = budget
      omitted = i
      break
    } else {
      omitted = i + 1
      break
    }
  }

  kept.reverse()
  if (omitted > 0) {
    const marker = `[... ${omitted} earlier ${omitted === 1 ? 'entry' : 'entries'} omitted ...]`
    if (used + marker.length + 1 <= budget) {
      kept.unshift(marker)
    } else if (kept.length > 1) {
      kept[0] = marker
    }
  }

  return `${header}\n\n${kept.join('\n')}`
}

// Carries over session-scoped permissions to the next agent. Command permissions are only kept within the same
// provider, because Claude matches exact commands whereas Antigravity matches command prefixes.
export function carryOverPermissions(
  approved: PermissionRequest[],
  fromProvider: string | null,
  toProvider: string
): PermissionRequest[] {
  const sameProvider = fromProvider !== null && fromProvider === toProvider
  return approved.filter((x) => x.action !== 'command' || sameProvider)
}

function collectEntries(sessions: SessionHistory[]): string[] {
  const entries: string[] = []
  const multiple = sessions.length > 1

  for (const { session, steps } of sessions) {
    const formatted = steps.map(formatStep).filter((x): x is string => x !== null)
    if (multiple) {
      entries.push(`--- Session: ${session.agentName} (${describeOutcome(session.state, session.error)}) ---`)
    }

    entries.push(...formatted)
  }

  return entries
}

function formatStep(step: StepView): string | null {
  switch (step.kind) {
    case 'thinking':
      return null

    case 'user': {
      const body = step.body.trim()
      return body ? `User: ${shortenMiddle(body, MAX_MESSAGE_CHARS)}` : null
    }

    case 'text': {
      // Skip nested sub-agent chatter; the parent agent step summarizes sub-agent work.
      if (step.parentKey !== null) {
        return null
      }

      const body = step.body.trim()
      return body ? `Agent: ${shortenMiddle(body, MAX_MESSAGE_CHARS)}` : null
    }

    case 'tool': {
      const status = step.state === 'done' ? '' : ` [${step.state}]`
      const input = firstLine(step.body, MAX_TOOL_BODY_CHARS)
      const output = firstLine(step.output, MAX_TOOL_OUTPUT_CHARS)
      const head = input ? `Tool ${step.title}${status}: ${input}` : `Tool ${step.title}${status}`
      return output ? `${head} -> ${output}` : head
    }

    case 'agent': {
      const status = step.state === 'done' ? '' : ` [${step.state}]`
      const detail = firstLine(step.output || step.body, MAX_TOOL_OUTPUT_CHARS)
      return detail ? `Subagent ${step.title}${status}: ${detail}` : `Subagent ${step.title}${status}`
    }

    case 'connection':
      return `MCP server ${step.title}: ${step.output || step.state}`
  }
}

function describeOutcome(state: SessionHistory['session']['state'], error: string | null): string {
  return error ? `${state} (${firstLine(error, 300)})` : state
}

function firstLine(text: string, limit: number): string {
  const clean = text.trim().replace(/\s+/g, ' ')
  return clean.length <= limit ? clean : `${clean.slice(0, limit)}...`
}

function shortenMiddle(text: string, limit: number): string {
  if (text.length <= limit) {
    return text
  }

  const marker = '\n[...]\n'
  const available = limit - marker.length
  if (available <= 20) {
    return text.slice(0, limit)
  }

  const head = Math.ceil(available / 2)
  const tail = Math.floor(available / 2)
  return `${text.slice(0, head)}${marker}${text.slice(-tail)}`
}
