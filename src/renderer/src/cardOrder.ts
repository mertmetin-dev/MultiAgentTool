import type { CardView, Orchestration } from '../../shared/types'
import { getStatus, type Status } from './texts'

// Display order inside a board list: running, waiting for answer, queued, failed/stopped, ready, then no status.
export function statusSortRank(status: Status | null): number {
  if (!status) {
    return 5
  }

  switch (status.look) {
    case 'running':
      return 0
    case 'waiting':
      return 1
    case 'queued':
      return 2
    case 'failed':
    case 'stopped':
      return 3
    case 'finished':
      return 4
    default:
      return 3
  }
}

// Returns a new array sorted by status rank while preserving the existing order within each group.
export function sortCardsByStatus(cards: readonly CardView[], orchestrations: Orchestration[]): CardView[] {
  return cards
    .map((card) => ({ card, rank: statusSortRank(getStatus(card, orchestrations)) }))
    .sort((a, b) => a.rank - b.rank)
    .map((x) => x.card)
}

// Maps a drop position in the status-sorted list back to the index in the stored list order (without the dragged card).
export function mapDropIndex(
  storedCards: readonly CardView[],
  displayedCards: readonly CardView[],
  draggedCard: CardView | undefined,
  dropIndex: number,
  orchestrations: Orchestration[]
): number {
  const draggedId = draggedCard?.id
  const storedOthers = draggedId === undefined ? storedCards : storedCards.filter((x) => x.id !== draggedId)
  const displayedOthers = draggedId === undefined ? displayedCards : displayedCards.filter((x) => x.id !== draggedId)
  const clampedDrop = Math.max(0, Math.min(dropIndex, displayedOthers.length))

  if (draggedCard) {
    const rank = statusSortRank(getStatus(draggedCard, orchestrations))
    const firstSame = displayedOthers.findIndex((x) => statusSortRank(getStatus(x, orchestrations)) === rank)
    if (firstSame !== -1) {
      let lastSame = firstSame
      while (lastSame + 1 < displayedOthers.length && statusSortRank(getStatus(displayedOthers[lastSame + 1], orchestrations)) === rank) {
        lastSame++
      }

      if (clampedDrop <= firstSame) {
        return storedOthers.findIndex((x) => x.id === displayedOthers[firstSame].id)
      }

      if (clampedDrop > lastSame) {
        return storedOthers.findIndex((x) => x.id === displayedOthers[lastSame].id) + 1
      }

      return storedOthers.findIndex((x) => x.id === displayedOthers[clampedDrop].id)
    }
  }

  const next = displayedOthers[clampedDrop]
  return next ? storedOthers.findIndex((x) => x.id === next.id) : storedOthers.length
}
