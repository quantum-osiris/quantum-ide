/**
 * Editor viewport sizing for the workbench (draggable splitter + Maximize toggle).
 *
 * The editor body height is persisted in localStorage under EDITOR_HEIGHT_KEY. PREPAINT_SCRIPT
 * (./prepaint-hints.ts) copies a valid stored value into the CSS variable EDITOR_HEIGHT_CSS_VAR on
 * <html> before first paint, and the editor renders `height: var(--qal-editor-h, DEFAULT)` until
 * React has read the same value, so a returning visitor's custom height never shifts the layout.
 *
 * Erasable TypeScript, no imports, so `node --test` can load it.
 */
export const EDITOR_HEIGHT_KEY = "qal.editor.height.v1"
export const EDITOR_HEIGHT_CSS_VAR = "--qal-editor-h"

/** Pixel height of one editor line (`leading-[20px]` at the root font size). */
export const EDITOR_LINE_PX = 20
/** Vertical padding of the editor body (`py-2.5` top + bottom). */
export const EDITOR_PADDING_PX = 20

/** Default body height: 30 lines with room for the native horizontal scrollbar. */
export const EDITOR_DEFAULT_HEIGHT = EDITOR_PADDING_PX + EDITOR_LINE_PX * 30 + 16
export const EDITOR_MIN_HEIGHT = EDITOR_PADDING_PX + EDITOR_LINE_PX * 5
// Preserve the full range of pixel heights saved with the previous 24px line spacing.
export const EDITOR_MAX_HEIGHT = 1172

export interface EditorHeightStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export function clampEditorHeight(px: number): number {
  if (!Number.isFinite(px)) return EDITOR_DEFAULT_HEIGHT
  return Math.min(EDITOR_MAX_HEIGHT, Math.max(EDITOR_MIN_HEIGHT, Math.round(px)))
}

/** Stored value, or null when absent / malformed / out of range (the default then applies). */
export function parseStoredEditorHeight(raw: string | null): number | null {
  if (raw === null || !/^\d{2,4}$/.test(raw.trim())) return null
  const n = Number(raw.trim())
  return n >= EDITOR_MIN_HEIGHT && n <= EDITOR_MAX_HEIGHT ? n : null
}

export function readEditorHeight(storage: EditorHeightStorage | null): number {
  if (!storage) return EDITOR_DEFAULT_HEIGHT
  try {
    return parseStoredEditorHeight(storage.getItem(EDITOR_HEIGHT_KEY)) ?? EDITOR_DEFAULT_HEIGHT
  } catch {
    return EDITOR_DEFAULT_HEIGHT
  }
}

export function writeEditorHeight(storage: EditorHeightStorage | null, px: number): void {
  if (!storage) return
  try {
    storage.setItem(EDITOR_HEIGHT_KEY, String(clampEditorHeight(px)))
  } catch {
    /* storage blocked: the size simply is not remembered */
  }
}

export function visibleEditorLines(px: number): number {
  return Math.max(1, Math.floor((px - EDITOR_PADDING_PX) / EDITOR_LINE_PX))
}

/** Keyboard model for the role="separator" splitter (WAI-ARIA window splitter pattern). */
export function editorHeightForKey(key: string, current: number, shift = false): number | null {
  const step = shift ? EDITOR_LINE_PX * 5 : EDITOR_LINE_PX
  switch (key) {
    case "ArrowDown":
      return clampEditorHeight(current + step)
    case "ArrowUp":
      return clampEditorHeight(current - step)
    case "PageDown":
      return clampEditorHeight(current + EDITOR_LINE_PX * 10)
    case "PageUp":
      return clampEditorHeight(current - EDITOR_LINE_PX * 10)
    case "Home":
      return EDITOR_MIN_HEIGHT
    case "End":
      return EDITOR_MAX_HEIGHT
    default:
      return null
  }
}
