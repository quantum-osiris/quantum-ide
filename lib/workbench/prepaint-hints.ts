import { HOW_IT_WORKS_KEY, LEGACY_ONBOARDING_KEY } from "./how-it-works-storage.ts"

/**
 * Pre-paint layout hints (CLS guard for the workbench).
 *
 * The home page is prerendered with the "How it works" panel open and auth unknown. Returning
 * visitors (drawer collapsed in localStorage) and signed-in visitors then collapsed it after
 * hydration, shifting the whole workbench grid up (CLS 0.36 in a production trace, 2026-12-01).
 *
 * PREPAINT_SCRIPT runs inline in <head> before first paint and sets data attributes on <html>;
 * globals.css hides the panel / signed-out banner under those attributes. The workbench calls
 * clearPrepaintHints() once React's own state has committed, so React owns visibility after.
 * The auth hint is a cookie-presence heuristic only (never read or parsed); it affects layout,
 * never access.
 */
export const DRAWER_HINT_ATTR = "data-qal-drawer"
export const AUTH_HINT_ATTR = "data-qal-auth"

export const PREPAINT_SCRIPT =
  `(function(){try{var d=document.documentElement,s=window.localStorage,` +
  `h=s.getItem(${JSON.stringify(HOW_IT_WORKS_KEY)}),l=s.getItem(${JSON.stringify(LEGACY_ONBOARDING_KEY)});` +
  `if(h==="collapsed"||(h!=="open"&&l==="1"))d.setAttribute(${JSON.stringify(DRAWER_HINT_ATTR)},"collapsed");` +
  `if(/(?:^|;\\s*)sb-[^=;]*-auth-token(?:\\.\\d+)?=/.test(document.cookie))d.setAttribute(${JSON.stringify(AUTH_HINT_ATTR)},"1")` +
  `}catch(e){}})();`

export function clearPrepaintHints(el: { removeAttribute(name: string): void }): void {
  el.removeAttribute(DRAWER_HINT_ATTR)
  el.removeAttribute(AUTH_HINT_ATTR)
}
