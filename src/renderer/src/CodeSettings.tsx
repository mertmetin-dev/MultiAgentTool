import type { CardInput } from '../../shared/types'
import { folderName } from './texts'

interface CodeSettingsProps {
  folder: string | null
  projects: string[]
  // Used when no other folder is chosen.
  listFolder: string | null
  isDisabled?: boolean
  onChange(change: Partial<Pick<CardInput, 'folder'>>): void
  onPickFolder(): Promise<string | null>
}

// Lets the user choose where the agent works.
export function CodeSettings({ folder, projects, listFolder, isDisabled, onChange, onPickFolder }: CodeSettingsProps) {
  async function pickFolder() {
    const picked = await onPickFolder()
    if (picked) {
      onChange({ folder: picked })
    }
  }

  return (
    <fieldset disabled={isDisabled}>
      <span>
        <strong>Çalışma klasörü</strong>
        <span className="muted"> Ajan bu klasörde dosya okur ve değiştirir. Diğer izinler Ayarlar sayfasında.</span>
      </span>
      <div className="folderRow">
        <FolderSelect folder={folder} projects={projects} listFolder={listFolder} onChange={(x) => onChange({ folder: x })} />
        <button className="soft" onClick={() => void pickFolder()}>Başka klasör</button>
      </div>
    </fieldset>
  )
}

interface FolderSelectProps {
  folder: string | null
  projects: string[]
  listFolder: string | null
  onChange(folder: string | null): void
}

function FolderSelect({ folder, projects, listFolder, onChange }: FolderSelectProps) {
  // A newly picked folder may not be saved on any card yet.
  const folders = folder && !projects.includes(folder) ? [...projects, folder] : projects
  const label = (path: string) => {
    const name = folderName(path)
    return folders.some((x) => x !== path && folderName(x) === name) ? `${name} (${path})` : name
  }

  return (
    <select value={folder ?? ''} title={folder ?? listFolder ?? undefined} aria-label="Klasör" onChange={(x) => onChange(x.target.value || null)}>
      <option value="">{listFolder ? `${folderName(listFolder)} (listenin klasörü)` : 'Boş çalışma klasörü'}</option>
      {folders.map((x) => <option key={x} value={x}>{label(x)}</option>)}
    </select>
  )
}
