# Neon AI Gateway for the Copilot

The signed-in Copilot can use models paid from the site's prepaid Neon AI credit, under a daily spending cap. It is off until every setting below is present, and the other providers work as before.

## Turn it on

1. Apply `db/migrations/017_ai_spend.sql` once, as the migrator, to the database that `NEON_DATABASE_URL` points to.
2. In the Neon console, open the project's production branch, select **Connect**, then **AI Gateway**. It shows the key and the branch address.
3. Add these to the hosting project as server-only variables, in **Production** only, and redeploy:

| Variable | Value |
| --- | --- |
| `NEON_AI_GATEWAY_TOKEN` | The key. It needs the `ai_gateway:invoke` scope. Never commit it or prefix it with `NEXT_PUBLIC_`. |
| `NEON_AI_GATEWAY_BASE_URL` | The branch address, with no path. |
| `QAL_NEON_AI_DAILY_CAP_USD` | The most the site may spend per UTC day, in US dollars, for example `5`. Up to 999.99. |

`QAL_IDENTITY_BACKEND` must be `neon`, because the cap is kept in that database. If a key is set and something else is missing, `/api/osiris/capabilities` lists the missing setting under `actions` for signed-in members.

A preview deployment with its own database keeps its own ledger, so its spending would come on top of the cap. That is why the key belongs in Production only.

To turn it off, remove `NEON_AI_GATEWAY_TOKEN` and redeploy.

## Who can spend

`POST /api/osiris/copilot` requires a signed-in member with write access to a workspace. Signed-out visitors and viewers cannot call it. The existing monthly token quota per organization still applies. The cap is shared by everyone, so one member can use up the day.

## Models

`lib/osiris/neon-models.ts` holds the only models the site will call and their prices. Any other model ID is refused, because a call without a known price cannot be held to the cap. Update prices there when Neon changes them.

The auto-router tries the member's own provider keys first, then Neon, then the site's other server keys:

| Request | Model |
| --- | --- |
| General questions, research summaries | `gpt-6-luna` |
| Circuit edits, quantum reasoning | `claude-sonnet-5-6` |

`claude-haiku-5-5` can be picked by hand.

## How the cap works

Every model call, including each tool step inside a turn, first reserves the most it could cost in `qal.ai_spend`. A database lock makes reservations one at a time across all server instances. If the reservation would pass the cap, the call is not sent. When the call ends, the reservation is replaced with the cost worked out from the token counts Neon reports.

- Requests already running are counted, because they hold reservations.
- A dropped stream, a crash or a provider server error keeps its full reservation. The cap can be reached early, not late.
- If the ledger cannot be reached, no Neon model is called.
- At the cap, the Copilot moves to the next configured provider. With none, the member sees that the daily allowance is used up and resets at 00:00 UTC. Compile, simulate and verify keep working.

It does not cover other apps or keys that spend the same Neon credit, and it relies on the prices in `neon-models.ts` being current. Neon's own account-wide daily limit still applies behind it.

## Checks

```bash
node scripts/run-tests.mjs tests/neon-ai-gateway.test.mjs
QAL_RLS_TEST_URL=<owner URL of an empty throwaway database> node scripts/check-identity-rls.mjs
```

Neither calls Neon. Today's spending, read as the database owner:

```sql
select model, count(*), sum(coalesce(charged_micros, reserved_micros)) / 1e6 as usd,
       count(*) filter (where charged_micros is null) as unsettled
from qal.ai_spend where day = (now() at time zone 'utc')::date group by model;
```
