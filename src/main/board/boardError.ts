import type { BoardErrorCode } from '../../shared/types'

// A request the board refuses. The code is translated in the user interface.
export class BoardError extends Error {
  readonly code: BoardErrorCode

  constructor(code: BoardErrorCode) {
    super(code)
    this.code = code
  }
}
