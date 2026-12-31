import { Archive, ArrowLeft, BookOpen, EyeOff, Palette, Trash2, X } from 'lucide-react'
import { type DragEvent, useState } from 'react'
import { LIST_COLORS, type BoardList, type CardView, type ListColor, type Orchestration } from '../../shared/types'
import { AddBox } from './AddBox'
import type { Dragged } from './BoardPage'
import { Card } from './Card'
import { mapDropIndex, sortCardsByStatus } from './cardOrder'
import { HIDDEN_LIST_TEXTS, LIST_COLOR_LABELS, LIST_COLOR_TEXTS } from './texts'
import type { BoardActions } from './useBoard'

interface ListProps {
  list: BoardList
  lists: BoardList[]
  cards: CardView[]
  currentSteps: Record<number, string>
  orchestrations: Orchestration[]
  allCards: Record<number, CardView>
  selectedId: number | null
  dragged: Dragged | null
  onDrag(dragged: Dragged | null): void
  actions: BoardActions
}

export function List({ list, lists, cards, currentSteps, orchestrations, allCards, selectedId, dragged, onDrag, actions }: ListProps) {
  const [isDropTarget, setIsDropTarget] = useState(false)
  const [isArchiveOpen, setIsArchiveOpen] = useState(false)
  const [isColorPickerOpen, setIsColorPickerOpen] = useState(false)
  // The latest first.
  const archived = Object.values(allCards)
    .filter((x) => x.listId === list.id && x.archivedAt !== null)
    .sort((a, b) => b.archivedAt!.localeCompare(a.archivedAt!))
  const displayed = sortCardsByStatus(cards, orchestrations)
  const doneCount = cards.filter((x) => x.doneAt !== null).length
  const { source, folder } = list.context
  const isDragged = dragged?.type === 'list' && dragged.id === list.id

  function onDragOver(event: DragEvent) {
    if (dragged?.type === 'card') {
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      setIsDropTarget(true)
    }
  }

  function onDragLeave(event: DragEvent) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDropTarget(false)
    }
  }

  function onDrop(event: DragEvent) {
    setIsDropTarget(false)
    if (dragged?.type === 'card') {
      event.preventDefault()
      onDrag(null)
      const index = isArchiveOpen
        ? cards.length
        : mapDropIndex(cards, displayed, allCards[dragged.id], findCardIndex(event), orchestrations)
      void actions.move(dragged.id, list.id, index)
    }
  }

  function pickColor(color: ListColor | null) {
    setIsColorPickerOpen(false)
    if (color !== list.color) {
      void actions.setListColor(list.id, color)
    }
  }

  return (
    // The column reaches down to the window edge, so a card can be dropped anywhere below the list as well.
    <div className="column" onDragEnter={onDragOver} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <section
        className={`list${isDropTarget ? ' dropTarget' : ''}${isDragged ? ' dragged' : ''}`}
        data-color={list.color ?? undefined}
        aria-label={list.name}
      >
        <div
          className="listHeader"
          draggable
          onDragStart={(x) => startDrag(x, list.name, () => onDrag({ type: 'list', id: list.id }))}
          onDragEnd={() => onDrag(null)}
        >
          <ListName name={list.name} onRename={(name) => actions.renameList(list.id, name)} />
          <button
            className={`plain round${isColorPickerOpen ? ' active' : ''}`}
            onClick={() => setIsColorPickerOpen((x) => !x)}
            aria-label={LIST_COLOR_TEXTS.button}
            aria-expanded={isColorPickerOpen}
            title={LIST_COLOR_TEXTS.button}
          >
            <Palette size={14} />
          </button>
          <button
            className="plain round"
            onClick={() => void actions.setListHidden(list.id, true)}
            aria-label={HIDDEN_LIST_TEXTS.hide}
            title={HIDDEN_LIST_TEXTS.hide}
          >
            <EyeOff size={14} />
          </button>
          {cards.length + archived.length > 0
            ? <span className="count">{isArchiveOpen ? `Arşiv · ${archived.length}` : cards.length}</span>
            : (
              <button className="plain round" onClick={() => void actions.removeList(list.id)} aria-label="Listeyi sil" title="Listeyi sil">
                <Trash2 size={14} />
              </button>
            )}
        </div>

        {isColorPickerOpen && (
          <div
            className="listColorPicker colorSwatches"
            role="group"
            aria-label={LIST_COLOR_TEXTS.button}
            onKeyDown={(x) => x.key === 'Escape' && setIsColorPickerOpen(false)}
          >
            <button
              className="colorSwatch none"
              aria-pressed={list.color === null}
              aria-label={LIST_COLOR_TEXTS.none}
              title={LIST_COLOR_TEXTS.none}
              onClick={() => pickColor(null)}
            >
              <X size={12} />
            </button>
            {LIST_COLORS.map((color) => (
              <button
                key={color}
                className="colorSwatch"
                data-swatch={color}
                aria-pressed={list.color === color}
                aria-label={LIST_COLOR_LABELS[color]}
                title={LIST_COLOR_LABELS[color]}
                onClick={() => pickColor(color)}
              />
            ))}
          </div>
        )}

        <p className="muted listContext" title={folder ? `Çalışma klasörü: ${folder}` : undefined}>
          <BookOpen size={13} />
          {source ?? 'Bu adda bir proje klasörü yok'}
        </p>

        <div className="cards">
          {isArchiveOpen && archived.length === 0 && <p className="muted emptyArchive">Arşivde kart yok.</p>}
          {(isArchiveOpen ? archived : displayed).map((card) => (
            <Card
              key={card.id}
              card={card}
              listFolder={folder}
              currentStep={currentSteps[card.id] ?? ''}
              orchestrations={orchestrations}
              lists={lists}
              cards={allCards}
              isSelected={card.id === selectedId}
              isDragged={dragged?.type === 'card' && dragged.id === card.id}
              onDragStart={isArchiveOpen ? undefined : (x) => startDrag(x, card.title, () => onDrag({ type: 'card', id: card.id }), true)}
              onDragEnd={() => onDrag(null)}
              onSelect={() => void actions.select(card.id)}
              onDone={(isDone) => void actions.setDone(card.id, isDone)}
              onArchive={(isArchived) => void actions.setArchived(card.id, isArchived)}
            />
          ))}
        </div>

        {isArchiveOpen
          ? <button className="plain addButton" onClick={() => setIsArchiveOpen(false)}><ArrowLeft size={15} />Listeye dön</button>
          : (
            <>
              <AddBox label="Kart ekle" placeholder="Ne yapılacak?" onAdd={(title) => actions.addCard(list.id, title)} />
              {doneCount > 0 && (
                <button className="plain addButton" onClick={() => void actions.archiveDone(list.id)}>
                  <Archive size={15} />{`Yapılanları arşivle (${doneCount})`}
                </button>
              )}
              {archived.length > 0 && (
                <button className="plain addButton" onClick={() => setIsArchiveOpen(true)}>
                  <Archive size={15} />Arşiv<span className="count">{archived.length}</span>
                </button>
              )}
            </>
          )}
      </section>
    </div>
  )
}

function ListName({ name, onRename }: { name: string; onRename(name: string): Promise<boolean> }) {
  const [draft, setDraft] = useState<string | null>(null)

  async function rename() {
    if (draft !== null && draft.trim() !== name) {
      await onRename(draft)
    }

    setDraft(null)
  }

  if (draft === null) {
    return <button className="listName" title="Adını değiştir" onClick={() => setDraft(name)}>{name}</button>
  }

  return (
    <input
      autoFocus
      className="listName"
      value={draft}
      aria-label="Liste adı"
      onChange={(x) => setDraft(x.target.value)}
      onBlur={() => void rename()}
      onKeyDown={(x) => {
        if (x.key === 'Escape') {
          setDraft(null)
        } else if (x.key === 'Enter' && !x.nativeEvent.isComposing) {
          x.currentTarget.blur()
        }
      }}
    />
  )
}

function startDrag(event: DragEvent, text: string, onStarted: () => void, compactImage = false) {
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', text)
  if (compactImage) setCompactDragImage(event, text)
  // Chromium ends the drag when the page changes while it is starting.
  setTimeout(onStarted)
}

let cardDragImage: HTMLElement | null = null

// The browser's drag image is a copy of the whole element, so a long card text makes it cover the drop target.
// This fixed, small copy is used instead. It stays in the page, offscreen, and is reused for every card drag.
function setCompactDragImage(event: DragEvent, text: string) {
  if (!cardDragImage) {
    cardDragImage = document.createElement('div')
    cardDragImage.className = 'cardDragImage'
    document.body.append(cardDragImage)
  }
  cardDragImage.textContent = text
  event.dataTransfer.setDragImage(cardDragImage, 20, 14)
}

// Counts the other cards whose middle is above the pointer.
function findCardIndex(event: DragEvent): number {
  return [...event.currentTarget.querySelectorAll('.card:not(.dragged)')].filter((x) => {
    const { top, height } = x.getBoundingClientRect()
    return event.clientY > top + height / 2
  }).length
}
