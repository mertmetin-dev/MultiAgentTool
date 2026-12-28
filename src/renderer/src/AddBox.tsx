import { Plus } from 'lucide-react'
import { useState } from 'react'

interface AddBoxProps {
  label: string
  placeholder: string
  // Shown below the box, limited to what fits the typed text.
  suggestions?: string[]
  onAdd(text: string): Promise<boolean>
}

// A button that turns into a text box. Stays open, so several things can be added in a row.
export function AddBox({ label, placeholder, suggestions = [], onAdd }: AddBoxProps) {
  const [draft, setDraft] = useState<string | null>(null)

  async function add() {
    if (draft?.trim() && (await onAdd(draft))) {
      setDraft('')
    }
  }

  if (draft === null) {
    return <button className="plain addButton" onClick={() => setDraft('')}><Plus size={15} />{label}</button>
  }

  const matches = suggestions.filter((x) => x.toLowerCase().includes(draft.trim().toLowerCase()))

  return (
    <div className="draft">
      <textarea
        autoFocus
        value={draft}
        placeholder={placeholder}
        aria-label={placeholder}
        rows={1}
        onChange={(x) => setDraft(x.target.value)}
        onKeyDown={(x) => {
          if (x.key === 'Escape') {
            setDraft(null)
          } else if (x.key === 'Enter' && !x.nativeEvent.isComposing) {
            x.preventDefault()
            void add()
          }
        }}
      />
      <div className="buttons">
        <button className="primary" onClick={() => void add()}>Ekle</button>
        <button className="plain" onClick={() => setDraft(null)}>Vazgeç</button>
      </div>
      {matches.length > 0 && (
        <div className="suggestions">
          {matches.map((x) => <button key={x} className="soft" onClick={() => void onAdd(x)}>{x}</button>)}
        </div>
      )}
    </div>
  )
}
