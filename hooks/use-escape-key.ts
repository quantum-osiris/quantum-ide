"use client"

import { useEffect, useEffectEvent } from "react"

/**
 * Calls `onEscape` when Escape is pressed while `active` is true.
 * The latest callback is always used without re-subscribing, so callers can pass inline closures
 * without the listener churning (or focus jumping) on every render.
 */
export function useEscapeKey(active: boolean, onEscape: () => void) {
  const handleEscape = useEffectEvent(onEscape)

  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      handleEscape()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [active])
}
