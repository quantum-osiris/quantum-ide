import { expect, test, type Page } from "@playwright/test"

const sample = `OPENQASM 3.0;
include "stdgates.inc";
qubit[5] q;
bit[5] c;
h q[0];
cx q[0],q[1];
ry(pi/2) q[2];
ry(0.2) q[2];
x q[3];
cx q[0],q[4];
ccx q[1],q[3],q[2];
c = measure q;`

const editor = (page: Page) => page.getByLabel("DNA-Lang and OpenQASM 3.0 Editor")
const suite = (page: Page) => page.getByTestId("circuit-suite")
const tab = (page: Page, name: string) => suite(page).getByRole("tab", { name })

test.beforeEach(async ({ page, baseURL }) => {
  await page.route("**/*", route => {
    const url = new URL(route.request().url())
    if (!baseURL || url.origin !== new URL(baseURL).origin) return route.abort()
    if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { configured: false } })
    return route.continue()
  })
  await page.goto("/")
  await expect(page.getByRole("status").filter({ hasText: "Last simulation" }).first()).toBeVisible()
  await expect(suite(page)).toBeVisible()
})

test("a pinned rotation survives fusion and the pass footer exposes the full Merkle root", async ({ page }) => {
  await editor(page).fill(sample)
  const rotations = suite(page).locator('[data-gate="ry"]')
  await expect(rotations.last()).toHaveAttribute("data-source-line", "8")
  await expect(suite(page)).toContainText("c[5]")
  await rotations.last().press("Enter")
  await expect(page.locator('[data-highlight-line="8"]')).toHaveCount(1)
  await expect(page.locator('[data-highlight-line="7"]')).toHaveCount(0)
  await tab(page, "Parallel Wire Diagram").press("ArrowRight")
  await expect(tab(page, "Pass-Optimized IR")).toBeFocused()
  await expect(rotations).toHaveCount(1)
  await expect(rotations).toHaveAttribute("data-source-indices", "2,3")
  await expect(rotations).toHaveAttribute("data-highlighted", "true")
  await expect(rotations).toHaveAccessibleName(/Source L7, L8/)
  const stats = page.getByTestId("circuit-stats")
  await expect(stats).toContainText("12 → 11")
  await expect(stats).toContainText("1 local rewrite")
  await stats.locator("summary").press("Space")
  await expect(stats.locator("code")).toBeVisible()
  await expect(stats.locator("code")).toHaveText(/^[a-f0-9]{64}$/)
  await expect(editor(page)).toHaveValue(sample)
})

test("a gene highlights every invocation and moving the caret picks one exact call", async ({ page }) => {
  const genes = page.getByTestId("gene-cost-bar").getByRole("button", { name: /^Genes/ })
  if (await genes.getAttribute("aria-expanded") === "false") await genes.click()
  const zcheck = page.getByTestId("gene-pill-zcheck")
  const selected = suite(page).locator('[data-gate][data-highlighted="true"]')
  await zcheck.hover()
  await expect(selected).toHaveCount(12)
  await zcheck.click()
  await expect(zcheck).toHaveAttribute("aria-pressed", "true")
  await tab(page, "Heavy-Hex vs QCCD Map").click()
  const routes = suite(page).getByRole("group", { name: /QCCD/ })
  await expect(routes.locator('[data-edge][data-highlighted="true"]')).toHaveCount(4)
  await tab(page, "Parallel Wire Diagram").click()
  const offset = (await editor(page).inputValue()).indexOf("zcheck() @ [1, 4]")
  expect(offset).toBeGreaterThan(0)
  await editor(page).focus()
  await editor(page).evaluate((el: HTMLTextAreaElement, i) => el.setSelectionRange(i, i), offset)
  await editor(page).press("ArrowRight")
  await expect(selected).toHaveCount(3)
  await expect(selected.nth(1)).toHaveAccessibleName(/CZ.*q\[1\], q\[4\]/)
  await expect(suite(page).locator('[data-column][data-highlighted="true"]')).toHaveCount(3)
})

test("routing fixtures share keyboard selection with wires across desktop and narrow panels", async ({ page }) => {
  await editor(page).fill(sample)
  await expect(suite(page).locator('[data-gate="ry"]').last()).toHaveAttribute("data-source-line", "8")
  await tab(page, "Parallel Wire Diagram").press("End")
  const maps = page.getByTestId("coupling-map")
  await expect(maps).toContainText("4 routing SWAPs")
  await expect(maps).toContainText("0 routing SWAPs")
  await expect(maps).toContainText("20 native 2Q")
  await expect(maps).toContainText("8 native 2Q")
  const nodes = maps.locator('[data-qubit="0"]')
  await expect(nodes).toHaveCount(2)
  await expect(nodes.first()).toHaveAccessibleName(/2Q degree 2.*⟨X, Y, Z⟩/)
  await nodes.first().press("Space")
  await expect(nodes.last()).toHaveAttribute("data-highlighted", "true")
  const qccd = maps.getByRole("group", { name: /QCCD/ })
  await expect(qccd.locator('[data-edge][data-highlighted="true"]')).toHaveCount(2)
  for (const width of [1440, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(maps).toBeVisible()
    await expect.poll(() => suite(page).evaluate(el =>
      [el, ...el.querySelectorAll("button, section")].every(n => n.scrollWidth <= n.clientWidth + 1)
    ), { message: `Circuit controls fit at ${width}px` }).toBe(true)
  }
  await tab(page, "Heavy-Hex vs QCCD Map").press("Home")
  await expect(suite(page).locator('[data-qubit="0"]')).toHaveAttribute("data-highlighted", "true")
  await expect(suite(page).locator('[data-gate][data-highlighted="true"]')).toHaveCount(4)
})
