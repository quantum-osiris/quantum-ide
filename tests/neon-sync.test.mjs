import assert from "node:assert/strict"
import { test } from "node:test"
import { readFileSync } from "node:fs"
import { readSync, SyncConflict, writeSync } from "../lib/neon/sync.ts"
import { sha256Text } from "../lib/osiris/sync-cli.ts"

const scope = { orgId: crypto.randomUUID(), workspaceId: crypto.randomUUID() }
const file = { filePath: "circuit/Bell.dna", content: "organism Bell {}" }
const input = { gitBranch: "feature/research", files: [file] }

function fixture(current) {
  const calls = []
  return { calls, async query(sql, values) {
    calls.push({ sql, values })
    if (sql.includes("for update")) return {
      rows: current ? [{ file_path: file.filePath, content_sha256: current }] : [],
    }
    if (sql.startsWith("insert")) return { rows: JSON.parse(values[4]) }
    return { rows: [] }
  } }
}

test("workspace manifest reads require the exact organization, workspace and branch", async () => {
  const db = fixture()
  assert.deepEqual(await readSync(db, scope, "main"), [])
  assert.deepEqual(db.calls[0].values, [scope.orgId, scope.workspaceId, "main"])
  assert.match(db.calls[0].sql, /org_id=\$1 and workspace_id=\$2.*git_branch=\$3/)
})

test("a stale or missing file rejects every file in a batch before mutation", async () => {
  for (const previous of ["b".repeat(64), null]) {
    const db = fixture(previous)
    const expectedSha256 = "a".repeat(64)
    await assert.rejects(writeSync(db, scope, { ...input, files: [
      { filePath: "other", content: "untouched" }, { ...file, expectedSha256 },
    ] }), e => {
      assert.ok(e instanceof SyncConflict)
      assert.equal(e.status, 409)
      assert.deepEqual(e.conflicts, [{ filePath:file.filePath, expectedSha256, currentSha256:previous }])
      return true
    })
    assert.equal(db.calls.length, 2)
    assert.match(db.calls[0].sql, /pg_advisory_xact_lock/)
    assert.match(db.calls[1].sql, /order by file_path for update/)
  }
})

test("sync writes digest and workspace metadata only, scoped to the authenticated actor", async () => {
  const expectedSha256 = "a".repeat(64)
  const db = fixture(expectedSha256)
  const rows = await writeSync(db, scope, { ...input, files:[{ ...file, expectedSha256 }] })
  assert.equal(rows[0].object, `workspaces/${scope.orgId}/${scope.workspaceId}/feature/research/${file.filePath}`)
  assert.equal(rows[0].sha, sha256Text(file.content))
  const { sql, values } = db.calls.at(-1)
  assert.match(sql, /on conflict \(org_id,workspace_id,file_path\) do update/)
  assert.match(sql, /updated_by=qal\.actor\(\)/)
  assert.ok(!JSON.stringify(values).includes(file.content))
  assert.deepEqual(values.slice(0,4), [scope.orgId,scope.workspaceId,input.gitBranch,null])
})

test("ambiguous paths, cross-workspace object keys and mismatched content fail before database access", async () => {
  const db = fixture()
  await assert.rejects(writeSync(db,scope,{ ...input, files:[file,file] }), /INVALID_SYNC_PATH/)
  await assert.rejects(writeSync(db,scope,{ ...input, gitBranch:"../outside" }), /INVALID_SYNC_PATH/)
  for (const storageObjectPath of ["workspaces/other/x", "https://example.org/test", "a/../b"]) {
    await assert.rejects(writeSync(db,scope,{ ...input, files:[{...file,storageObjectPath}] }), /INVALID_STORAGE_PATH/)
  }
  await assert.rejects(writeSync(db,scope,{ ...input, files:[{ ...file,contentSha256:"f".repeat(64) }] }), /CONTENT_HASH_MISMATCH/)
  assert.equal(db.calls.length,0)
})

test("009 grants writes only to the manifest, with authenticated updater and both role checks", () => {
  const sql = readFileSync("db/migrations/009_sync_writes.sql","utf8")
  assert.doesNotMatch(sql,/copilot_|grant delete|qal_import|security definer/)
  assert.match(sql,/updated_by=qal\.actor\(\)/)
  assert.match(sql,/qal\.allowed\(org_id,true\)/)
  assert.match(sql,/m\.user_id=qal\.actor\(\) and m\.role in \('owner','admin','operator','member'\)/)
  assert.match(sql,/update \(content_sha256, storage_object_path, git_branch, commit_sha, updated_by, updated_at\)/)
})
