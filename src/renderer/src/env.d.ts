import type { BoardApi } from '../../shared/types'

declare global {
  interface Window {
    board: BoardApi
  }
}
