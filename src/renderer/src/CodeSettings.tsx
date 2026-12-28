import type { CardInput, CardKind } from '../../shared/types'
import { folderName } from './texts'

interface CodeSettingsProps {
  kind: CardKind
  folder: string | null
  projects: string[]
  // Used when no other folder is chosen.
  projectFolder: string | null
  isDisabled?: boolean
  onChange(change: Partial<Pick<CardInput, 'kind' | 'folder'>>): void
  onPickFolder(): Promise<string | null>
}

// Lets the user allow an agent to change files, and choose where.
export function CodeSettings({ kind, folder, projects, projectFolder, isDisabled, onChange, onPickFolder }: CodeSettingsProps) {
  async function pickFolder() {
    const picked = await onPickFolder()
    if (picked) {
      onChange({ folder: picked })
    }
  }

  return (
    <fieldset disabled={isDisabled}>
      <label className="switchRow">
        <span>
          <strong>Kod işi</strong>
          <span className="muted">Ajan seçtiğin klasörde dosya değiştirebilir. Diğer izinler Ayarlar sayfasında.</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={kind === 'code'}
          onChange={(x) => onChange({ kind: x.target.checked ? 'code' : 'general' })}
        />
      </label>
      {kind === 'code' && (
        <div className="folderRow">
          <FolderSelect folder={folder} projects={projects} projectFolder={projectFolder} onChange={(x) => onChange({ folder: x })} />
          <button className="soft" onClick={() => void pickFolder()}>Başka klasör</button>
        </div>
      )}
    </fieldset>
  )
}

interface FolderSelectProps {
  folder: string | null
  projects: string[]
  projectFolder: string | null
  onChange(folder: string | null): void
}

function FolderSelect({ folder, projects, projectFolder, onChange }: FolderSelectProps) {
  // A newly picked folder may not be saved on any card yet.
  const folders = folder && !projects.includes(folder) ? [...projects, folder] : projects
  const label = (path: string) => {
    const name = folderName(path)
    return folders.some((x) => x !== path && folderName(x) === name) ? `${name} (${path})` : name
  }

  return (
    <select value={folder ?? ''} title={folder ?? projectFolder ?? undefined} aria-label="Proje" onChange={(x) => onChange(x.target.value || null)}>
      <option value="" disabled={!projectFolder}>
        {projectFolder ? `${folderName(projectFolder)} (listenin projesi)` : 'Proje seç'}
      </option>
      {folders.map((x) => <option key={x} value={x}>{label(x)}</option>)}
    </select>
  )
}
