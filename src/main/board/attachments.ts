import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, extname, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { AppFolders } from './appFolders'
import { BoardError } from './boardError'
import type { AttachmentRow } from './database'

export const MAX_ATTACHMENT_SIZE = 25 * 1024 * 1024
const CONVERT_TIMEOUT = 15_000
const MAX_DISPLAY_LENGTH = 120
const MAX_STORED_STEM_LENGTH = 80

interface FileTypeInfo {
  mimeType: string
  isImage: boolean
  convertWithTextutil?: boolean
}

const ALLOWED_TYPES: Record<string, FileTypeInfo> = {
  '.png': { mimeType: 'image/png', isImage: true },
  '.jpg': { mimeType: 'image/jpeg', isImage: true },
  '.jpeg': { mimeType: 'image/jpeg', isImage: true },
  '.webp': { mimeType: 'image/webp', isImage: true },
  '.gif': { mimeType: 'image/gif', isImage: true },
  '.pdf': { mimeType: 'application/pdf', isImage: false },
  '.doc': { mimeType: 'application/msword', isImage: false, convertWithTextutil: true },
  '.docx': {
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    isImage: false,
    convertWithTextutil: true
  },
  '.txt': { mimeType: 'text/plain', isImage: false },
  '.md': { mimeType: 'text/markdown', isImage: false },
  '.rtf': { mimeType: 'application/rtf', isImage: false, convertWithTextutil: true }
}

export const ALLOWED_ATTACHMENT_EXTENSIONS = Object.keys(ALLOWED_TYPES).map((x) => x.slice(1))

export type TextConverter = (source: string, target: string) => Promise<void>

export interface SavedAttachment {
  name: string
  storedName: string
  mimeType: string
  size: number
  isImage: boolean
  textName: string | null
}

// Copies attached files into per-card folders inside the app data directory and converts Word documents on macOS.
export class AttachmentStore {
  private readonly convert: TextConverter | null

  constructor(private readonly folders: AppFolders, convert?: TextConverter | null) {
    this.convert = convert !== undefined ? convert : process.platform === 'darwin' ? convertWithTextutil : null
  }

  getFolder(cardId: number): string {
    return resolve(this.folders.getAttachmentFolder(cardId))
  }

  getFilePath(cardId: number, storedName: string): string {
    return resolveInside(this.getFolder(cardId), storedName)
  }

  async save(cardId: number, sourcePath: string): Promise<SavedAttachment> {
    if (typeof sourcePath !== 'string' || !sourcePath.trim()) {
      throw new BoardError('attachmentNotFound')
    }

    let size: number
    try {
      const stats = statSync(sourcePath)
      if (!stats.isFile()) {
        throw new BoardError('attachmentNotFound')
      }

      size = stats.size
    } catch (error) {
      if (error instanceof BoardError) {
        throw error
      }

      throw new BoardError('attachmentNotFound')
    }

    const displayName = sanitizeDisplayName(sourcePath)
    const ext = extname(displayName).toLowerCase()
    const info = ALLOWED_TYPES[ext]
    if (!info) {
      throw new BoardError('attachmentTypeNotAllowed')
    }

    if (size > MAX_ATTACHMENT_SIZE) {
      throw new BoardError('attachmentTooLarge')
    }

    const folder = this.getFolder(cardId)
    mkdirSync(folder, { recursive: true })
    const storedName = createStoredName(displayName, ext)
    const target = resolveInside(folder, storedName)
    try {
      copyFileSync(sourcePath, target)
    } catch (error) {
      console.error(`Copying attachment to ${target} failed`, error)
      throw new BoardError('attachmentFailed')
    }

    const textName = info.convertWithTextutil ? await this.tryConvert(folder, target, storedName) : null
    return { name: displayName, storedName, mimeType: info.mimeType, size, isImage: info.isImage, textName }
  }

  needsConversion(cardId: number, rows: AttachmentRow[]): boolean {
    if (!this.convert || rows.length === 0) {
      return false
    }

    const folder = this.getFolder(cardId)
    return rows.some((row) => {
      const ext = extname(row.storedName).toLowerCase()
      if (ALLOWED_TYPES[ext]?.convertWithTextutil !== true) {
        return false
      }

      if (!row.textName) {
        return true
      }

      try {
        return !existsSync(resolveInside(folder, row.textName))
      } catch {
        return true
      }
    })
  }

  // Synchronous fast path when no textutil conversion is needed, so runner.reserve() runs without yielding.
  describeForAgent(cardId: number, rows: AttachmentRow[]): { folder: string; text: string } | null {
    if (rows.length === 0) {
      return null
    }

    const folder = this.getFolder(cardId)
    const lines: string[] = []
    for (const row of rows) {
      let filePath: string
      try {
        filePath = resolveInside(folder, row.storedName)
      } catch {
        continue
      }

      if (!existsSync(filePath)) {
        continue
      }

      const ext = extname(row.storedName).toLowerCase()
      const needsText = ALLOWED_TYPES[ext]?.convertWithTextutil === true
      if (needsText) {
        let textPath: string | null = null
        if (row.textName) {
          try {
            const candidate = resolveInside(folder, row.textName)
            if (existsSync(candidate)) {
              textPath = candidate
            }
          } catch {
            // Fall through to unavailable text.
          }
        }

        lines.push(textPath
          ? `- ${row.name} (converted from ${ext} to plain text): ${textPath}`
          : `- ${row.name} (could not convert ${ext} to plain text): ${filePath}`)
      } else {
        lines.push(`- ${row.name}: ${filePath}`)
      }
    }

    if (lines.length === 0) {
      return null
    }

    return {
      folder,
      text: [
        'Attachments for this task (read-only; you may read these files outside the current folder, do not modify them):',
        ...lines
      ].join('\n')
    }
  }

  // Prepares attachment paths for an agent run, converting any unconverted documents when possible.
  async prepareForAgent(
    cardId: number,
    rows: AttachmentRow[],
    onConverted: (attachmentId: number, textName: string) => void
  ): Promise<{ folder: string; text: string } | null> {
    if (rows.length === 0) {
      return null
    }

    const folder = this.getFolder(cardId)
    const updated: AttachmentRow[] = []
    for (const row of rows) {
      let filePath: string
      try {
        filePath = resolveInside(folder, row.storedName)
      } catch {
        continue
      }

      if (!existsSync(filePath)) {
        continue
      }

      const ext = extname(row.storedName).toLowerCase()
      if (ALLOWED_TYPES[ext]?.convertWithTextutil === true) {
        const textName = await this.ensureTextName(folder, filePath, row, onConverted)
        updated.push({ ...row, textName })
      } else {
        updated.push(row)
      }
    }

    return this.describeForAgent(cardId, updated)
  }

  removeFile(cardId: number, storedName: string, textName: string | null): void {
    const folder = this.getFolder(cardId)
    for (const name of [storedName, textName]) {
      if (!name) {
        continue
      }

      try {
        rmSync(resolveInside(folder, name), { force: true })
      } catch (error) {
        console.warn(`Removing attachment file ${name} failed`, error)
      }
    }

    try {
      if (existsSync(folder) && readdirSync(folder).length === 0) {
        rmSync(folder, { recursive: true, force: true })
      }
    } catch {
      // Ignore cleanup errors for empty folder check.
    }
  }

  removeCardFolder(cardId: number): void {
    this.folders.removeAttachments(cardId)
  }

  private async ensureTextName(
    folder: string,
    filePath: string,
    row: AttachmentRow,
    onConverted: (attachmentId: number, textName: string) => void
  ): Promise<string | null> {
    if (row.textName) {
      try {
        const existing = resolveInside(folder, row.textName)
        if (existsSync(existing)) {
          return row.textName
        }
      } catch {
        // Fall through to re-convert.
      }
    }

    const converted = await this.tryConvert(folder, filePath, row.storedName)
    if (converted) {
      onConverted(row.id, converted)
      return converted
    }

    return null
  }

  private async tryConvert(folder: string, source: string, storedName: string): Promise<string | null> {
    if (!this.convert) {
      return null
    }

    const textName = `${storedName}.txt`
    const target = resolveInside(folder, textName)
    try {
      await this.convert(source, target)
      if (existsSync(target)) {
        return textName
      }
    } catch (error) {
      console.warn(`Converting ${storedName} to text failed`, error)
      rmSync(target, { force: true })
    }

    return null
  }
}

export function sanitizeDisplayName(rawPath: string): string {
  // Handle both POSIX and Windows separators so paths from any source stay a single file name.
  const base = (rawPath.split(/[\\/]/).at(-1) ?? '').replace(/\p{Cc}/gu, '').replace(/[<>:"/\\|?*]/g, '_').trim()
  const ext = extname(base).toLowerCase()
  const rawStem = ext ? base.slice(0, -ext.length) : base
  const cleanStem = rawStem.replace(/^\.+|\.+$/g, '').replace(/\s+/g, ' ').trim() || 'file'
  const maxStem = Math.max(1, MAX_DISPLAY_LENGTH - ext.length)
  return `${cleanStem.slice(0, maxStem)}${ext}`
}

function createStoredName(displayName: string, ext: string): string {
  const stem = displayName.slice(0, displayName.length - ext.length)
  const safeStem = stem
    .normalize('NFKD')
    .replace(/[^\w.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, MAX_STORED_STEM_LENGTH) || 'file'
  return `${randomUUID().slice(0, 8)}-${safeStem}${ext}`
}

// Guarantees the resolved path is a direct child of the card's attachment folder.
export function resolveInside(folder: string, fileName: string): string {
  if (!fileName || fileName === '.' || fileName === '..' || /[\\/\0]/.test(fileName)) {
    throw new BoardError('attachmentNotFound')
  }

  const root = resolve(folder)
  const target = resolve(root, fileName)
  if (dirname(target) !== root) {
    throw new BoardError('attachmentNotFound')
  }

  return target
}

async function convertWithTextutil(source: string, target: string): Promise<void> {
  await promisify(execFile)('/usr/bin/textutil', ['-convert', 'txt', '-output', target, source], {
    timeout: CONVERT_TIMEOUT
  })
}
