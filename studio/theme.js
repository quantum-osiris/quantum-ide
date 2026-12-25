// Runs before first paint. Only an explicit Quantum Agent Lab preference selects dark.
(() => {
  const key = "qal-theme"
  const root = document.documentElement
  const color = document.querySelector('meta[name="theme-color"]')
  let toggle

  function apply(dark) {
    root.classList.toggle("dark", dark)
    root.classList.toggle("light", !dark)
    if (color) color.content = dark ? "#090e15" : "#f3f6fa"
    if (toggle) {
      const label = dark ? "Switch to light mode" : "Switch to dark mode"
      toggle.setAttribute("aria-label", label)
      toggle.title = label
    }
  }

  let saved
  try {
    saved = window.localStorage.getItem(key)
  } catch {
    // Private browsing and embedded WebViews can deny access to storage itself.
  }
  apply(saved === "dark")
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) apply(event.newValue === "dark")
  })
  document.addEventListener("DOMContentLoaded", () => {
    toggle = document.getElementById("theme-toggle")
    apply(root.classList.contains("dark"))
    toggle.addEventListener("click", () => {
      const dark = !root.classList.contains("dark")
      apply(dark)
      try {
        window.localStorage.setItem(key, dark ? "dark" : "light")
      } catch {
        // Keep the selected theme for this document even when saving is unavailable.
      }
    })
  }, { once: true })
})()
