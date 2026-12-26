// Isolated PostgreSQL regression. No network or persistent database.
// d=$(mktemp -d) && npm install --prefix "$d" --ignore-scripts @electric-sql/pglite@0.6.4
// NODE_PATH="$d/node_modules" node --test tests/retired-provider-db.mjs
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import test from "node:test"

const { PGlite } = createRequire(import.meta.url)("@electric-sql/pglite")
const read = (file) => readFileSync(new URL("../supabase/" + file, import.meta.url), "utf8")
const migration = read("migrations/20261224050838_retire_quantinuum_writes.sql")
const vault = read("migrations/20261121000002_osiris_sprint2_vault_quota_verified.sql").split("create index")[0]
const providerConfig = read("migrations/20261121000006_osiris_quantinuum_nexus_provider.sql").split("-- 2. Hardware")[0]
const providers = read("migrations/20261207021841_osiris_google_bluequbit_providers.sql")
const fixtureId = "00000000-0000-4000-8000-000000000001"
const insert = `insert into public.tenant_provider_secrets(org_id, provider, encrypted_access_token, connected_by, config)
  values ('${fixtureId}', $1, 'fixture', '${fixtureId}', $2::jsonb)`
const retired = "quantinuum_nexus"
const legacy = `update public.tenant_provider_secrets set `
const whereRetired = ` where provider = 'quantinuum_nexus'`
const rejected = (promise) => assert.rejects(promise, { code: "23514" })

for (const quotas of [false, true]) {
  test(`retired provider write guard (legacy quota table present: ${quotas})`, async (t) => {
    const db = new PGlite()
    t.after(() => db.close())
    // Exercise the original table/check definitions with isolated FK fixtures.
    // This checks write semantics, independent of the live project's RLS policies.
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users (id uuid primary key);
      create table public.organizations (id uuid primary key);
      create table public.workspaces (id uuid primary key);
      insert into auth.users values ('${fixtureId}');
      insert into public.organizations values ('${fixtureId}');
      insert into public.workspaces values ('${fixtureId}'), (gen_random_uuid());
      ${vault}
      ${providerConfig}
      ${providers}
    `)
    if (quotas) {
      await db.exec("grant select on workspaces to service_role; set qal.test_scope = 'disposable'")
      await db.exec(read("review/legacy_quota_disposable.sql"))
      await db.exec(`insert into workspace_provider_quotas(workspace_id, provider) values ('${fixtureId}', '${retired}')`)
    }
    const save = (provider, config = {}) => db.query(insert, [provider, JSON.stringify(config)])
    await save(retired, { defaultTarget: "H2-1E", maxHqc: 25 })
    await save("ionq", { defaultTarget: "Helios-1" })
    const snapshot = () => db.query("select * from tenant_provider_secrets order by provider").then(r => r.rows)
    const before = await snapshot()
    await db.exec(migration)
    assert.deepEqual(await snapshot(), before)
    await rejected(save(retired))
    await rejected(db.query(insert + " on conflict(org_id,provider) do update set label='replaced'", [retired, "{}"]))
    for (const patch of ["label='new'", "provider='github'", "encrypted_access_token='new'", "revoked_at=now(),provider='github'"]) {
      await rejected(db.exec(legacy + patch + whereRetired))
    }
    await db.exec(legacy + "revoked_at=now(),updated_at=now()" + whereRetired)
    await rejected(db.exec(legacy + "revoked_at=null" + whereRetired))
    await db.exec("delete from tenant_provider_secrets" + whereRetired)
    assert.equal((await snapshot()).length, 1)
    await rejected(save(retired))
    await db.exec(legacy + "label='allowed' where provider='ionq'")
    for (const defaultTarget of ["quantinuum_nexus", "Helios-1", " H2-1E ", "h1_1", "qNexus", "H2-1SC", "H21E-v2", "H21SC (syntax checker)", "nexus/H2-1", "Selene", "qccd", ["H2-1"]]) {
      await rejected(save("ibm_quantum", { defaultTarget }))
    }
    await rejected(save("ibm_quantum", { maxHqc: 0 }))
    await rejected(db.exec(legacy + `config='{"defaultTarget":"h2_1"}' where provider='ionq'`))
    await db.exec(legacy + `config='{"defaultTarget":"ionq_forte"}' where provider='ionq'`)
    await save("ibm_quantum", { defaultTarget: "ibm_fez", maxShots: 1024 })
    for (const provider of ["github", "zenodo", "aws_braket", "bluequbit", "openai", "anthropic", "mistral", "google"]) {
      await save(provider)
    }
    await rejected(db.exec(legacy + "provider='quantinuum_nexus' where provider='ionq'"))
    assert.equal((await snapshot()).length, 10)
    if (quotas) {
      await db.exec("set role service_role")
      await rejected(db.exec("update workspace_provider_quotas set provider='bluequbit'"))
      await rejected(db.exec("update workspace_provider_quotas set monthly_cap_usd=100"))
      const quota = `insert into workspace_provider_quotas(workspace_id, provider, monthly_cap_usd)
        select id, $1, 10 from workspaces where id <> '${fixtureId}'`
      await rejected(db.query(quota, [retired]))
      await db.query(quota, ["bluequbit"])
      const { rows } = await db.query(`select reserve_bluequbit_quota(id,2) as remaining from workspaces where id <> '${fixtureId}'`)
      assert.equal(Number(rows[0].remaining), 8)
    }
  })
}
