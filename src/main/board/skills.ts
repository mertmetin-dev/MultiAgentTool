import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import type { ProviderSkills, SkillInfo, SkillScope } from '../../shared/types'
import type { AgentOptions } from '../agents/options'
import { expandHome } from './appFolders'

const SKILL_FILE = 'SKILL.md'
const MAX_SKILL_FILE_BYTES = 256 * 1024

export interface NamedFolder {
  name: string
  path: string
}

export interface ParsedSkill {
  name: string
  description: string
}

interface SkillRoot {
  path: string
  scope: SkillScope
  source: string
}

// Reads all skills of every configured provider from its global, notes, and project skill folders.
export function readSkills(
  options: AgentOptions,
  projectFolders: string[],
  getNoteFolders: (providerKey: string) => NamedFolder[],
  home = homedir()
): ProviderSkills[] {
  return Object.entries(options.providers).map(([key, provider]) => {
    const roots = collectRoots(
      provider.skillFolders ?? [],
      provider.projectSkillFolders ?? [],
      getNoteFolders(key),
      projectFolders,
      home
    )
    return {
      provider: provider.name,
      color: provider.color,
      skills: readProviderSkills(roots, home)
    }
  })
}

function collectRoots(
  globalFolders: string[],
  projectRelative: string[],
  noteFolders: NamedFolder[],
  projectFolders: string[],
  home: string
): SkillRoot[] {
  const roots: SkillRoot[] = []
  for (const folder of globalFolders) {
    roots.push({ path: expandHomeWith(folder, home), scope: 'global', source: '' })
  }

  for (const { name, path } of noteFolders) {
    for (const relative of projectRelative) {
      roots.push({ path: join(path, relative), scope: 'notes', source: name })
    }
  }

  for (const folder of projectFolders) {
    const name = basename(folder)
    for (const relative of projectRelative) {
      roots.push({ path: join(folder, relative), scope: 'project', source: name })
    }
  }

  return roots
}

function readProviderSkills(roots: SkillRoot[], home: string): SkillInfo[] {
  const seenRoots = new Set<string>()
  const seenFiles = new Set<string>()
  const skills: SkillInfo[] = []

  for (const root of roots) {
    const realRoot = tryRealDirectory(root.path)
    if (!realRoot || seenRoots.has(realRoot)) {
      continue
    }

    seenRoots.add(realRoot)
    for (const entry of readEntries(root.path)) {
      if (entry.startsWith('.')) {
        continue
      }

      const skillDir = join(root.path, entry)
      if (!isRealDirectory(skillDir)) {
        continue
      }

      const skillFile = join(skillDir, SKILL_FILE)
      const realFile = tryRealFile(skillFile)
      if (!realFile || seenFiles.has(realFile)) {
        continue
      }

      const content = tryReadText(skillFile)
      if (content === null) {
        continue
      }

      seenFiles.add(realFile)
      const parsed = parseSkillFrontmatter(content)
      skills.push({
        name: parsed.name || entry,
        description: parsed.description,
        scope: root.scope,
        source: root.source,
        path: shortenHome(skillFile, home)
      })
    }
  }

  return skills.sort((a, b) => a.name.localeCompare(b.name) || a.source.localeCompare(b.source) || a.path.localeCompare(b.path))
}

// Extracts "name" and "description" from the YAML front matter of a SKILL.md file.
export function parseSkillFrontmatter(content: string): ParsedSkill {
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/)
  if (!/^---\s*$/.test(lines[0] ?? '')) {
    return { name: '', description: '' }
  }

  const end = lines.findIndex((line, index) => index > 0 && /^(?:---|\.\.\.)\s*$/.test(line))
  if (end < 0) {
    return { name: '', description: '' }
  }

  const fields: Record<string, string> = {}
  const block = lines.slice(1, end)
  for (let i = 0; i < block.length; i++) {
    const line = block[i]
    if (!line.trim() || /^\s*#/.test(line)) {
      continue
    }

    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line)
    if (!match) {
      continue
    }

    const key = match[1]
    const raw = match[2]
    const { value, nextIndex } = readYamlValue(raw, block, i)
    i = nextIndex
    if (key === 'name' || key === 'description') {
      fields[key] = value
    }
  }

  return {
    name: (fields.name ?? '').replace(/\s+/g, ' ').trim(),
    description: (fields.description ?? '').trim()
  }
}

function readYamlValue(raw: string, lines: string[], index: number): { value: string; nextIndex: number } {
  const trimmed = raw.trim()
  const blockMatch = /^([|>])(?:[+-]?\d+|\d+[+-]?|[+-])?(?:\s+#.*)?$/.exec(trimmed)
  if (blockMatch) {
    const style = blockMatch[1]
    const { collected, nextIndex } = collectIndented(lines, index)
    return { value: formatBlockScalar(collected, style === '>'), nextIndex }
  }

  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed[0]
    if (hasClosingQuote(trimmed, quote)) {
      return { value: unquote(trimmed, quote), nextIndex: index }
    }

    const parts = [trimmed]
    let nextIndex = index
    while (nextIndex + 1 < lines.length) {
      nextIndex++
      const next = lines[nextIndex].trim()
      parts.push(next)
      if (hasClosingQuote(` ${next}`, quote)) {
        break
      }
    }

    return { value: unquote(parts.join(' '), quote), nextIndex }
  }

  const { collected, nextIndex } = collectIndented(lines, index)
  if (!trimmed) {
    const plain = collected.map((x) => x.trim()).filter(Boolean)
    return { value: plain.join(' '), nextIndex }
  }

  if (collected.length === 0) {
    return { value: trimmed, nextIndex }
  }

  const extra = collected.map((x) => x.trim()).filter(Boolean)
  return { value: [trimmed, ...extra].join(' '), nextIndex }
}

function collectIndented(lines: string[], index: number): { collected: string[]; nextIndex: number } {
  const collected: string[] = []
  let nextIndex = index
  while (nextIndex + 1 < lines.length) {
    const next = lines[nextIndex + 1]
    if (next.trim() === '' || /^\s+/.test(next)) {
      collected.push(next)
      nextIndex++
    } else {
      break
    }
  }

  while (collected.length > 0 && collected[collected.length - 1].trim() === '') {
    collected.pop()
  }

  return { collected, nextIndex }
}

function formatBlockScalar(lines: string[], folded: boolean): string {
  const indents = lines.filter((x) => x.trim() !== '').map((x) => /^(\s*)/.exec(x)![1].length)
  if (indents.length === 0) {
    return ''
  }

  const minIndent = Math.min(...indents)
  const stripped = lines.map((x) => (x.trim() === '' ? '' : x.slice(minIndent)))
  if (!folded) {
    return stripped.join('\n').trim()
  }

  const paragraphs: string[] = []
  let current: string[] = []
  for (const line of stripped) {
    if (line === '') {
      if (current.length > 0) {
        paragraphs.push(current.join(' '))
        current = []
      }
    } else {
      current.push(line.trim())
    }
  }

  if (current.length > 0) {
    paragraphs.push(current.join(' '))
  }

  return paragraphs.join('\n').trim()
}

function hasClosingQuote(text: string, quote: string): boolean {
  if (text.length < 2 || !text.endsWith(quote)) {
    return false
  }

  if (quote === "'") {
    return true
  }

  let backslashes = 0
  for (let i = text.length - 2; i >= 0 && text[i] === '\\'; i--) {
    backslashes++
  }

  return backslashes % 2 === 0
}

function unquote(text: string, quote: string): string {
  const inner = text.startsWith(quote) && text.endsWith(quote) && text.length >= 2 ? text.slice(1, -1) : text
  if (quote === "'") {
    return inner.replace(/''/g, "'")
  }

  return inner
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
}

function readEntries(folder: string): string[] {
  try {
    return readdirSync(folder)
  } catch {
    return []
  }
}

function isRealDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function tryRealDirectory(path: string): string | null {
  try {
    return statSync(path).isDirectory() ? realpathSync(path) : null
  } catch {
    return null
  }
}

function tryRealFile(path: string): string | null {
  try {
    const stat = statSync(path)
    return stat.isFile() && stat.size <= MAX_SKILL_FILE_BYTES ? realpathSync(path) : null
  } catch {
    return null
  }
}

function tryReadText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function expandHomeWith(path: string, home: string): string {
  if (path === '~' || path.startsWith('~/')) {
    return home + path.slice(1)
  }

  return expandHome(path)
}

function shortenHome(path: string, home: string): string {
  const normalized = resolve(path)
  const normalizedHome = resolve(home)
  return normalized === normalizedHome
    ? '~'
    : normalized.startsWith(`${normalizedHome}/`) || normalized.startsWith(`${normalizedHome}\\`)
      ? `~${normalized.slice(normalizedHome.length)}`
      : normalized
}
