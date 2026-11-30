/**
 * Persistence for the workbench "How it works" drawer.
 *
 * Migration from the old onboarding strip: it stored LEGACY_ONBOARDING_KEY = "1" when dismissed. A visitor
 * who dismissed the old strip keeps it collapsed; the new key is written once. Collapsing still writes the
 * legacy key, so an older build (or a revert) also keeps the strip hidden; reopening removes it.
 *
 * Erasable TypeScript, no imports, so `node --test` can load it.
 */
export const LEGACY_ONBOARDING_KEY = "qal.onboarding.dismissed.v1"
export const HOW_IT_WORKS_KEY = "qal.howitworks.v2"

export type DrawerState = "open" | "collapsed"
export type CollapseReason = "first-edit" | "first-run" | "user" | "escape"

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function readDrawerState(storage: StorageLike | null, fallback: DrawerState): DrawerState {
  if (!storage) return fallback
  try {
    const current = storage.getItem(HOW_IT_WORKS_KEY)
    if (current === "open" || current === "collapsed") return current
    if (storage.getItem(LEGACY_ONBOARDING_KEY) === "1") {
      storage.setItem(HOW_IT_WORKS_KEY, "collapsed")
      return "collapsed"
    }
  } catch {
    /* storage blocked: use the fallback */
  }
  return fallback
}

export function writeDrawerState(storage: StorageLike | null, state: DrawerState): void {
  if (!storage) return
  try {
    storage.setItem(HOW_IT_WORKS_KEY, state)
    if (state === "collapsed") storage.setItem(LEGACY_ONBOARDING_KEY, "1")
    else storage.removeItem(LEGACY_ONBOARDING_KEY)
  } catch {
    /* storage blocked: state lasts for this page view only */
  }
}

/** Whether an event should auto-collapse the drawer: only the first edit or user-started run, once. */
export function shouldAutoCollapse(state: DrawerState, alreadyAutoCollapsed: boolean): boolean {
  return state === "open" && !alreadyAutoCollapsed
}
