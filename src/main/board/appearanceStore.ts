import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import {
  ACCENT_COLORS, type AccentColor, type AppearanceSettings, DEFAULT_APPEARANCE, THEME_MODES, type ThemeMode
} from '../../shared/types'
import { getText } from '../agents/json'

// Knows the chosen theme mode and accent color of the app.
export class AppearanceStore {
  private readonly file: string

  constructor(file: string) {
    this.file = file
  }

  read(): AppearanceSettings {
    const saved = this.load()
    const theme = getText(saved, 'theme') as ThemeMode | undefined
    const accent = getText(saved, 'accent') as AccentColor | undefined
    return {
      theme: theme && THEME_MODES.includes(theme) ? theme : DEFAULT_APPEARANCE.theme,
      accent: accent && ACCENT_COLORS.includes(accent) ? accent : DEFAULT_APPEARANCE.accent
    }
  }

  set(change: Partial<AppearanceSettings>): AppearanceSettings {
    const current = this.read()
    const next: AppearanceSettings = {
      theme: change.theme && THEME_MODES.includes(change.theme) ? change.theme : current.theme,
      accent: change.accent && ACCENT_COLORS.includes(change.accent) ? change.accent : current.accent
    }
    const draft = `${this.file}.new`
    writeFileSync(draft, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
    renameSync(draft, this.file)
    return next
  }

  private load(): unknown {
    try {
      return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : undefined
    } catch (error) {
      console.error(`Reading ${this.file} failed`, error)
      return undefined
    }
  }
}
