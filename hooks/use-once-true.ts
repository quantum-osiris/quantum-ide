"use client"

import { useState } from "react"

/**
 * True from the first render in which `value` is true. Mount a dialog or panel with this so its code
 * loads on first use, while its state and closing behaviour survive later toggles.
 */
export function useOnceTrue(value: boolean): boolean {
  const [seen, setSeen] = useState(value)
  if (value && !seen) setSeen(true)
  return seen || value
}
