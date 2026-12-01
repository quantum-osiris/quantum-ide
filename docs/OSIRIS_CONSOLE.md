# OSIRIS console (`public/osiris-console/`)

A dependency-free developer console for the local OSIRIS services. It is a client of the
**OSIRIS IDE API v1**, defined in `osiris-cli/docs/api/osiris-ide-api-v1.json`, and served by
`osiris-cli/osiris_cli/ide_api.py`.

| Panel | What it shows | Backend |
|---|---|---|
| Workspace | GitHub identity (from the API), policy gates, local branches, allowlisted repos | `osiris_cli.github_gateway` |
| DNA-Lang Editor | Source, diagnostics, circuit, OpenQASM 3, slice pipeline, outcomes vs exact distribution, governance verification, evidence receipt | `dnalang`, `qiskit-aer`, `osiris_governance` |
| Organism Lab | `organism_sim` ALPHA trajectory and audited summary | `organism_sim` |
| Governance | GitHub proposals → deterministic decision; write proposals are dry-run only; receipt chains | `osiris_governance.github_policy` |
| Research | Vertical-slice runs from the receipt chain; the claims register with verdicts | `osiris_cli.claims` |

## Run

```bash
python -m osiris_cli.ide_api --port 8765 --console-dir <this repo>/public/osiris-console \
    --workspace <checkout> ...        # open http://127.0.0.1:8765/
```

Deep links: `#editor`, `#editor:run`, `#organism:run`, `#governance`, `#research`.

### Session token

Each time the service starts it writes a new session token to `$OSIRIS_HOME/ide_session.token`
(`~/.osiris/ide_session.token` when `OSIRIS_HOME` is unset), readable by your user only. The service
refuses to start if that file would be readable by other users or apps.

The token is not in the page. Static files are served without authentication, and on Android every
app shares the loopback interface, so any app could fetch the page. The console asks for the token
once per tab. Print it with:

```bash
cat ~/.osiris/ide_session.token
```

Paste it into the console. The console keeps it in `sessionStorage` for that tab only. A
`401 TOKEN_REQUIRED` (for example after the service restarts with a new token) clears it and asks
again.

## Relationship to the Next.js app

- These are static files. Next.js would also serve them at `/osiris-console/index.html`.
- Served that way, though, they would not work. The page must come from the OSIRIS service itself,
  because the console calls relative `/api/v1/...` paths and the service refuses cross-origin requests.
- Embedding the console in a Next.js route, behind a local proxy, is **not implemented**. It was not attempted because Node.js is not installed on the development node and this repo's dependencies include 18 `"latest"` specifiers (see the Sprint 0 dependency audit).
- No existing file in this repo was modified.

## Security properties (enforced by the server, relied on here)

- Every API value is inserted with `textContent`; nothing from the API is parsed as HTML.
- There are no inline scripts and no inline style attributes, so the page works under `script-src 'self'; style-src 'self'`.
- The console cannot execute a GitHub write. Executing one needs the owner's SYS-021 grant at a terminal.
- The session token never appears in the page. The operator supplies it, and it is kept in `sessionStorage`
  for that tab only. The token form has no `name` attribute and its submit handler never navigates, so the
  token cannot end up in a URL.
