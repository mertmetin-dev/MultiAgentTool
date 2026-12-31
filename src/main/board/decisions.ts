// What a waiting proposal is comes from the fields it is stored with, never from what a client says about it.

// The fields every proposal has. All the others say what an approval opens, so a note leaves them empty. A new kind of
// proposal brings a field of its own and is not taken for a note.
const COMMON_FIELDS = new Set(['id', 'sessionId', 'project', 'text', 'state', 'cardId', 'agentName'])

export function isNoteDecision(decision: object): boolean {
  return Object.entries(decision).every(([name, value]) => COMMON_FIELDS.has(name) || value === null)
}

// A request for a command, a file or a folder, and nothing else besides.
export function isPermissionDecision<T extends object>(decision: T): boolean {
  const { permission, ...rest } = decision as { permission?: unknown }
  return !!permission && isNoteDecision(rest)
}

// What a phone may do with a proposal. A request of a card with a list can also be allowed for good. "local" is only
// answered on the computer, and "closed" does not wait for an answer.
export type RemoteApproval = 'note' | 'request' | 'listRequest' | 'local' | 'closed'
