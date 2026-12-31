import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from 'react'

interface ResizableWidthOptions {
  storageKey: string
  defaultWidth: number
  minWidth: number
  maxWidth: number
  // Minimum space kept for the rest of the window when clamping on smaller screens.
  minRemainingWidth?: number
}

interface ResizableWidthResult {
  width: number
  maxWidth: number
  isResizing: boolean
  onPointerDown(event: ReactPointerEvent<HTMLElement>): void
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function readStoredWidth(storageKey: string, fallback: number): number {
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (raw === null) {
      return fallback
    }

    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : fallback
  } catch {
    return fallback
  }
}

function saveStoredWidth(storageKey: string, width: number): void {
  try {
    window.localStorage.setItem(storageKey, String(Math.round(width)))
  } catch {
    // Ignore storage failures (e.g. restricted storage).
  }
}

// Manages a resizable right-side panel width with viewport clamping and localStorage persistence.
export function useResizableWidth({
  storageKey,
  defaultWidth,
  minWidth,
  maxWidth,
  minRemainingWidth = 280
}: ResizableWidthOptions): ResizableWidthResult {
  const computeMaxWidth = useCallback(
    () => Math.max(minWidth, Math.min(maxWidth, window.innerWidth - minRemainingWidth)),
    [minWidth, maxWidth, minRemainingWidth]
  )

  const [viewportMax, setViewportMax] = useState(computeMaxWidth)
  const [storedWidth, setStoredWidth] = useState(() => readStoredWidth(storageKey, defaultWidth))
  const [isResizing, setIsResizing] = useState(false)

  const width = clamp(storedWidth, minWidth, viewportMax)
  const widthRef = useRef(width)
  widthRef.current = width

  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null)

  useEffect(() => {
    function onWindowResize() {
      setViewportMax(computeMaxWidth())
    }

    window.addEventListener('resize', onWindowResize)
    return () => window.removeEventListener('resize', onWindowResize)
  }, [computeMaxWidth])

  useEffect(() => {
    if (!isResizing) {
      return
    }

    document.body.classList.add('resizing')

    function onPointerMove(event: PointerEvent) {
      const drag = dragRef.current
      if (!drag) {
        return
      }

      const currentMax = computeMaxWidth()
      const next = clamp(drag.startWidth + (drag.startX - event.clientX), minWidth, currentMax)
      widthRef.current = next
      setStoredWidth(next)
    }

    function finish() {
      dragRef.current = null
      saveStoredWidth(storageKey, widthRef.current)
      setIsResizing(false)
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)

    return () => {
      document.body.classList.remove('resizing')
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
    }
  }, [isResizing, computeMaxWidth, minWidth, storageKey])

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) {
      return
    }

    event.preventDefault()
    dragRef.current = { startX: event.clientX, startWidth: widthRef.current }
    setIsResizing(true)
  }, [])

  return { width, maxWidth: viewportMax, isResizing, onPointerDown }
}
