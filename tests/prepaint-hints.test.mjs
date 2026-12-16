import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import vm from "node:vm"
import {
  AUTH_HINT_ATTR,
  DRAWER_HINT_ATTR,
  PREPAINT_SCRIPT,
  clearPrepaintHints,
} from "../lib/workbench/prepaint-hints.ts"
import { HOW_IT_WORKS_KEY, LEGACY_ONBOARDING_KEY } from "../lib/workbench/how-it-works-storage.ts"

function run({ store = {}, cookie = "", throwOnStorage = false } = {}) {
  const attrs = {}
  const documentElement = { setAttribute: (k, v) => { attrs[k] = v } }
  const localStorage = {
    getItem: (k) => {
      if (throwOnStorage) throw new Error("SecurityError")
      return Object.hasOwn(store, k) ? store[k] : null
    },
  }
  vm.runInNewContext(PREPAINT_SCRIPT, { window: { localStorage }, document: { documentElement, cookie } })
  return attrs
}

test("first visit: no hints, panel stays visible as prerendered", () => {
  assert.deepEqual(run(), {})
})

test("collapsed drawer and legacy dismissal hide the panel before paint", () => {
  assert.equal(run({ store: { [HOW_IT_WORKS_KEY]: "collapsed" } })[DRAWER_HINT_ATTR], "collapsed")
  assert.equal(run({ store: { [LEGACY_ONBOARDING_KEY]: "1" } })[DRAWER_HINT_ATTR], "collapsed")
  assert.deepEqual(run({ store: { [HOW_IT_WORKS_KEY]: "open", [LEGACY_ONBOARDING_KEY]: "1" } }), {})
})

test("supabase auth cookie (plain or chunked) sets the auth hint; lookalikes do not", () => {
  assert.equal(run({ cookie: "a=1; sb-abcd-auth-token=x" })[AUTH_HINT_ATTR], "1")
  assert.equal(run({ cookie: "sb-abcd-auth-token.0=x" })[AUTH_HINT_ATTR], "1")
  assert.deepEqual(run({ cookie: "xsb-abcd-auth-token=x; sb-abcd-auth-token-code-verifier=y" }), {})
})

test("blocked storage never throws", () => {
  assert.deepEqual(run({ throwOnStorage: true }), {})
})

test("clearPrepaintHints removes both attributes", () => {
  const removed = []
  clearPrepaintHints({ removeAttribute: (k) => removed.push(k) })
  assert.deepEqual(removed.sort(), [AUTH_HINT_ATTR, DRAWER_HINT_ATTR].sort())
})

test("layout injects the script in <head> and CSS keys match the attributes", () => {
  const layout = readFileSync(new URL("../app/layout.tsx", import.meta.url), "utf8")
  assert.match(layout, /<head>[\s\S]*PREPAINT_SCRIPT[\s\S]*<\/head>[\s\S]*<body/)
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8")
  assert.ok(css.includes(`html[${DRAWER_HINT_ATTR}="collapsed"] [data-testid="how-it-works-panel"]`))
  assert.ok(css.includes(`html[${AUTH_HINT_ATTR}="1"] [data-signed-out-banner]`))
  const wb = readFileSync(new URL("../components/workbench/osiris-ide-workbench.tsx", import.meta.url), "utf8")
  // The homepage now uses a collapsed-by-default help drawer and global auth navigation.
  // Keep the hint lifecycle guard; do not require the retired signed-out banner.
  const drawer = readFileSync(new URL("../components/workbench/how-it-works-drawer.tsx", import.meta.url), "utf8")
  assert.match(drawer, /data-testid="how-it-works-panel"/)
  assert.match(wb, /useState<DrawerState>\("collapsed"\)/)
  assert.match(wb, /if \(!drawerHydrated \|\| isSignedIn === null\) return\s+clearPrepaintHints\(document\.documentElement\)/)
  assert.doesNotMatch(wb, /data-signed-out-banner/)
})
