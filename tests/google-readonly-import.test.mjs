import assert from "node:assert/strict"
import test from "node:test"
import {
  GoogleReadonlyImportError,
  exchangeGoogleRefreshToken,
  importGoogleDriveReadonly,
  isForbiddenSecretFilename,
  listGoogleDriveReadonly,
  parseIpynbToAttributableMarkdown,
  scrubGoogleSecretTokens,
  validateReadonlyGoogleScopes,
} from "../lib/osiris/google-readonly-import.ts"

test("isForbiddenSecretFilename blocks secrets while allowing .env.example", () => {
  assert.equal(isForbiddenSecretFilename(".env"), true)
  assert.equal(isForbiddenSecretFilename(".env.local"), true)
  assert.equal(isForbiddenSecretFilename("apikey_prod.json"), true)
  assert.equal(isForbiddenSecretFilename("id_ed25519"), true)
  assert.equal(isForbiddenSecretFilename("osiris-debug.keystore"), true)
  assert.equal(isForbiddenSecretFilename(".env.example"), false)
  assert.equal(isForbiddenSecretFilename("adaptive_qec.dna"), false)
  assert.equal(isForbiddenSecretFilename("heron_study.ipynb"), false)
})

test("scrubGoogleSecretTokens redacts OAuth and API secrets deterministically", () => {
  const sample = [
    "Access: ya29.a0AfB_byC1234567890abcdefghijklmnop",
    "Refresh: 1//04xyzABCDEFGHIJKLMNOPQRSTUVWXYZ123456",
    "ClientSecret: GOCSPX-abcdef1234567890XYZ",
  ].join("\n")

  const { cleanText, redactionsApplied } = scrubGoogleSecretTokens(sample)
  assert.equal(redactionsApplied, 3)
  assert.ok(!cleanText.includes("ya29.a0AfB"))
  assert.ok(!cleanText.includes("1//04xyz"))
  assert.ok(!cleanText.includes("GOCSPX-abcdef"))
  assert.match(cleanText, /\[REDACTED:GOOGLE_ACCESS_TOKEN:sha256:[0-9a-f]{10}\]/)
  assert.match(cleanText, /\[REDACTED:GOOGLE_REFRESH_TOKEN:sha256:[0-9a-f]{10}\]/)
  assert.match(cleanText, /\[REDACTED:GOOGLE_CLIENT_SECRET:sha256:[0-9a-f]{10}\]/)
})

test("validateReadonlyGoogleScopes rejects broad write/send scopes", () => {
  validateReadonlyGoogleScopes(
    "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/notebooks.readonly",
  )

  assert.throws(
    () => validateReadonlyGoogleScopes("https://www.googleapis.com/auth/drive"),
    (err) => err instanceof GoogleReadonlyImportError && err.code === "WRITE_SCOPE_REJECTED",
  )

  assert.throws(
    () => validateReadonlyGoogleScopes("https://www.googleapis.com/auth/gmail.send"),
    (err) => err instanceof GoogleReadonlyImportError && err.code === "WRITE_SCOPE_REJECTED",
  )
})

test("parseIpynbToAttributableMarkdown extracts dna::}{::lang circuit and scrubs tokens", () => {
  const ipynb = JSON.stringify({
    nbformat: 4,
    cells: [
      {
        cell_type: "markdown",
        source: ["# Heron r2 Study\n", "Testing dna::}{::lang adaptive repetition code."],
      },
      {
        cell_type: "code",
        source: [
          "organism BellPair {\n",
          "  gene entangle() on q0, q1 {\n",
          "    helix q0;\n",
          "    bond q0, q1;\n",
          "  }\n",
          "}\n",
        ],
      },
      {
        cell_type: "code",
        source: "leak = 'ya29.a0AfB_byC1234567890abcdefghijklmnop'",
      },
    ],
  })

  const res = parseIpynbToAttributableMarkdown(ipynb, "heron_study.ipynb")
  assert.equal(res.redactionsApplied, 1)
  assert.ok(!res.markdown.includes("ya29.a0AfB"))
  assert.ok(res.extractedCircuitSource?.includes("organism BellPair"))
})

test("listGoogleDriveReadonly and importGoogleDriveReadonly mint deterministic RFC 8785 receipts", async () => {
  const requestedUrls = []
  const sampleIpynb = JSON.stringify({
    nbformat: 4,
    cells: [
      { cell_type: "markdown", source: ["## Benchmark Summary\n", "1024 shots on simulator."] },
      { cell_type: "code", source: ["OPENQASM 3.0;\nqubit[2] q;\nh q[0];\ncx q[0], q[1];"] },
    ],
  })

  const mockFetch = async (url, init) => {
    const u = String(url)
    requestedUrls.push({ method: init?.method ?? "GET", url: u })

    if (u.startsWith("https://oauth2.googleapis.com/token")) {
      return new Response(
        JSON.stringify({
          access_token: "ya29.unit_test_readonly_access_token_123456",
          scope: "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/notebooks.readonly",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    }

    if (u.includes("/drive/v3/files?")) {
      return new Response(
        JSON.stringify({
          files: [
            {
              id: "nb_qasm_01",
              name: "bell_parity.ipynb",
              mimeType: "application/vnd.google.colaboratory",
              modifiedTime: "2026-12-10T12:00:00Z",
            },
            {
              id: "secret_02",
              name: ".env.production",
              mimeType: "text/plain",
              modifiedTime: "2026-12-10T11:00:00Z",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    }

    if (u.includes("/drive/v3/files/secret_02?")) {
      return new Response(
        JSON.stringify({ id: "secret_02", name: ".env.production", mimeType: "text/plain" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    }

    if (u.includes("/drive/v3/files/nb_qasm_01?") && !u.includes("alt=media")) {
      return new Response(
        JSON.stringify({
          id: "nb_qasm_01",
          name: "bell_parity.ipynb",
          mimeType: "application/vnd.google.colaboratory",
          size: String(Buffer.byteLength(sampleIpynb, "utf8")),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    }

    if (u.includes("/drive/v3/files/nb_qasm_01?alt=media")) {
      return new Response(sampleIpynb, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    }

    return new Response("not found", { status: 404 })
  }

  const token = await exchangeGoogleRefreshToken({
    clientId: "cid",
    clientSecret: "csec",
    refreshToken: "rtok",
    fetchImpl: mockFetch,
  })
  assert.equal(token, "ya29.unit_test_readonly_access_token_123456")

  const files = await listGoogleDriveReadonly({
    accessToken: token,
    notebooksOnly: true,
    fetchImpl: mockFetch,
  })
  assert.equal(files.length, 2)
  assert.equal(files[0].isNotebook, true)
  assert.equal(files[1].blockedSecretName, true)

  // Secret-shaped file rejected before alt=media download
  await assert.rejects(
    () => importGoogleDriveReadonly({ accessToken: token, fileId: "secret_02", fetchImpl: mockFetch }),
    (err) => err instanceof GoogleReadonlyImportError && err.code === "FORBIDDEN_SECRET_FILENAME",
  )
  assert.equal(
    requestedUrls.some((r) => r.url.includes("secret_02?alt=media")),
    false,
  )

  const fixedTime = "2026-12-10T12:30:00.000Z"
  const imp1 = await importGoogleDriveReadonly({
    accessToken: token,
    fileId: "nb_qasm_01",
    nowIso: fixedTime,
    fetchImpl: mockFetch,
  })
  const imp2 = await importGoogleDriveReadonly({
    accessToken: token,
    fileId: "nb_qasm_01",
    nowIso: fixedTime,
    fetchImpl: mockFetch,
  })

  assert.equal(imp1.receipt_sha256, imp2.receipt_sha256)
  assert.equal(imp1.receipt_sha256.length, 64)
  assert.equal(imp1.receipt.execution_class, "CLASSICAL_SIMULATOR")
  assert.equal(imp1.receipt.hardware, false)
  assert.equal(imp1.receipt.learnable, false)
  assert.equal(imp1.receipt.training_eligible, false)
  assert.ok(imp1.extractedCircuitSource?.startsWith("OPENQASM 3.0;"))
})
