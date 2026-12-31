import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { StepImageView } from '../../shared/types'

export const MAX_STEP_IMAGE_SIZE = 25 * 1024 * 1024
const MAX_IMAGES_PER_STEP = 20

const IMAGE_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp'
}

const MARKDOWN_TARGET = /!?\[[^\]]*\]\(([^)\r\n]+)\)/g
const INLINE_CODE = /`([^`\r\n]+)`/g
const FILE_URI = /file:\/\/[^\s"'`<>|;,)\]]+/gi
const PATH_REFERENCE = /(?:~\/|\/|\.\.?\/|[\p{L}\p{N}_.-]+\/)[^\s"'`<>|;,()[\]]+\.(?:png|jpe?g|webp|gif|bmp)(?![\p{L}\p{N}_-])/giu
const EXTERNAL_URL = /^(?:https?|data|mailto):/i

export interface ResolvedStepImage {
  id: string
  name: string
  path: string
  mimeType: string
  size: number
}

export function isStepImageId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{16}$/.test(value)
}

export function toStepImageViews(images: ResolvedStepImage[]): StepImageView[] {
  return images.map(({ id, name }) => ({ id, name }))
}

// Finds existing local image files referenced in an agent text step.
export function extractStepImages(body: string, folder: string | null): ResolvedStepImage[] {
  if (!body) {
    return []
  }

  const candidates = collectCandidates(body)
  if (candidates.length === 0) {
    return []
  }

  const seen = new Set<string>()
  const images: ResolvedStepImage[] = []

  for (const raw of candidates) {
    const resolved = resolveImageCandidate(raw, folder)
    if (!resolved || seen.has(resolved.path)) {
      continue
    }

    seen.add(resolved.path)
    images.push(resolved)
    if (images.length >= MAX_IMAGES_PER_STEP) {
      break
    }
  }

  return images
}

function collectCandidates(body: string): string[] {
  const hits: { index: number; raw: string }[] = []

  for (const match of body.matchAll(MARKDOWN_TARGET)) {
    const raw = unwrapMarkdownTarget(match[1])
    if (raw) {
      hits.push({ index: match.index, raw })
    }
  }

  for (const match of body.matchAll(INLINE_CODE)) {
    const raw = match[1].trim()
    if (raw) {
      hits.push({ index: match.index, raw })
    }
  }

  for (const match of body.matchAll(FILE_URI)) {
    hits.push({ index: match.index, raw: match[0] })
  }

  for (const match of body.matchAll(PATH_REFERENCE)) {
    hits.push({ index: match.index, raw: match[0] })
  }

  hits.sort((a, b) => a.index - b.index)
  return hits.map((x) => x.raw)
}

function unwrapMarkdownTarget(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith('<')) {
    const end = trimmed.indexOf('>')
    return end > 1 ? trimmed.slice(1, end).trim() : ''
  }

  // Strip optional Markdown link title such as: path/to/image.png "preview"
  const titleMatch = trimmed.match(/^(.+?)\s+(?:"[^"]*"|'[^']*')$/)
  return (titleMatch ? titleMatch[1] : trimmed).trim()
}

function resolveImageCandidate(raw: string, folder: string | null): ResolvedStepImage | null {
  const cleaned = raw.trim().replace(/^["'<]+|["'>]+$/g, '')
  if (!cleaned || EXTERNAL_URL.test(cleaned)) {
    return null
  }

  let filePath: string | null = null
  if (/^file:\/\//i.test(cleaned)) {
    try {
      const stripped = cleaned.replace(/[?#].*$/, '')
      filePath = fileURLToPath(stripped)
    } catch {
      return null
    }
  } else {
    const stripped = cleaned.replace(/[?#].*$/, '')
    if (stripped.startsWith('~/')) {
      filePath = resolve(homedir(), stripped.slice(2))
    } else if (isAbsolute(stripped)) {
      filePath = resolve(stripped)
    } else if (folder) {
      filePath = resolve(folder, stripped)
    }
  }

  if (!filePath) {
    return null
  }

  const ext = extname(filePath).toLowerCase()
  const mimeType = IMAGE_MIME_TYPES[ext]
  if (!mimeType) {
    return null
  }

  try {
    const stats = statSync(filePath)
    if (!stats.isFile() || stats.size <= 0 || stats.size > MAX_STEP_IMAGE_SIZE) {
      return null
    }

    return {
      id: createHash('sha256').update(filePath).digest('hex').slice(0, 16),
      name: basename(filePath),
      path: filePath,
      mimeType,
      size: stats.size
    }
  } catch {
    return null
  }
}
