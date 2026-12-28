// Reads JSON whose shape is not guaranteed.

export function get(value: unknown, name: string): unknown {
  return isObject(value) && Object.hasOwn(value, name) ? (value[name] ?? undefined) : undefined
}

export function getText(value: unknown, name: string): string | undefined {
  const text = get(value, name)
  return typeof text === 'string' ? text : undefined
}

export function getNumber(value: unknown, name: string): number {
  const number = get(value, name)
  return typeof number === 'number' ? number : 0
}

export function getList(value: unknown, name: string): unknown[] {
  const list = get(value, name)
  return Array.isArray(list) ? list : []
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Shows a single argument as it is, and several as "name: value" lines.
export function toReadableText(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }

  if (!isObject(value)) {
    return JSON.stringify(value) ?? ''
  }

  const entries = Object.entries(value)
  return entries.length === 1
    ? toReadableText(entries[0][1])
    : entries.map(([name, item]) => `${name}: ${toReadableText(item)}`).join('\n')
}
