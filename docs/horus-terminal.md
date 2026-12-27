# Hosted HORUS workspace

Open **Terminal** in the Workbench status bar or on `/ide-platform/terminal`. A verified Neon workspace member with write access can start one disposable Ubuntu session per workspace. Provisioning downloads signed Ubuntu indexes and pinned tools. Allow roughly a minute for cold boot. This consumes normal Vercel Sandbox resources. No model keys, provider vault or hardware dispatch are attached.

## Use the workspace

* **Split** shows the same PTY and Copilot as the two focus tabs. Tab completes shell input. F6 moves focus to the view controls. Ctrl+C interrupts a foreground shell process. Stop interrupts a running tool.
* Try `check HORUS version`, `list files`, `write a Python test`, `test bell.py` and `debug`. To specify exact shell input, use `/run` followed by the command. The separate tool shell starts in `/workspace` on each run. Use `.venv/bin/python` or an explicit directory in the command. Interactive shell exports, directory changes and stdin are private to the interactive shell.
* **Explain & Teach** annotates common options, pipeline connections and exit codes. Only a small set of exact diagnostic strings runs without approval. Check the full command and file contents before approval. A write replaces existing files. A batch interrupted mid-write can leave some files updated. An approval expires in 90 seconds and authorizes one operation.
* **Code** starts with a copy of the active source. Edit a draft, review a write, then run the file. Use `read filename.py` then `rename old_name to new_name` for a reviewed whole-word substitution, including strings and comments. Use `/write filename` followed by a newline and contents for exact source. Python runs the file, TypeScript checks types, and `qal-qasm` compiles with the Workbench engine. None of these actions overwrite the main editor.
* **/assist** asks OSIRIS Auto-Router for a free hosted response. Try `/assist Explain why a Bell pair has even Z parity`. Check the preview and choose **Send to OSIRIS**. The file and terminal tail are off by default. You can attach the displayed excerpts, up to 6,000 and 1,800 characters respectively. External providers may retain prompts and replies for training. Keep confidential material out. Stop cancels the wait but cannot retract content already shared.
* **/local** uses the preinstalled browser language model where available. It uses a limited file excerpt and the terminal tail on the device. It never downloads a model or contacts the gateway. Both modes label generated material [ASSERTED] and submit suggestions to the normal terminal approval policy.
* **Research** searches public Zenodo records. Search and download transmit the selected query or file identifier only after you click. Downloads are limited to 3 MiB. Zenodo often publishes only an MD5. Supply an independently obtained SHA-256 to verify these files. An observed digest alone never qualifies a file for verified import. The review compares record descriptions and cites exact DOIs. It does not claim to have read full text. Check excerpts before publishing.
* Import benchmark JSON or CSV in the manuscript tool. Preserve null values, missing uncertainty and the supplied evidence tier. Download Markdown, LaTeX, BibTeX, Zenodo metadata and evidence together, or stage them for further work. Publishing is manual.
* Download drafts, receipts and paper ZIPs **before closing**. The PTY closes after three idle minutes. The VM expires after 15 minutes including setup. Leaving the tab requests deletion. A network interruption can hold the slot until expiry. No shell replay or history is saved by the app. Never type credentials into the VM. Pattern filters cannot reliably identify secrets typed one character at a time or encoded by a program.

## Operations and trust

The Next.js POST route verifies origin, Neon session, membership, role and enterprise SSO policy. A per-membership Postgres advisory lock serializes Vercel reservations. No schema changes are needed. Vercel project OIDC must allow the Sandbox SDK to list, create, update and delete project sandboxes. No deployment credentials reach the shell. A single-use 256-bit random ticket travels in the first WSS frame, bound to the application origin. Only its SHA-256 is provisioned. Disconnect ends the bridge and deletes the VM through an authenticated DELETE request. Provisioning errors, missing isolation controls and unavailable credentials fail closed.

The separate `/api/horus/terminal/assist` route checks the current Neon session, same-origin request, workspace write permissions, enterprise SSO, cloud policy and per-turn organization quota. `OSIRIS_NO_CLOUD=1` disables remote assistance. It authenticates to Vercel AI Gateway via project OIDC. OSIRIS classifies the request, preferring Flint for code edits and Nemotron Lightning Free otherwise. Each candidate must have explicit zero prices in the live model catalogue and the pinned provider endpoint. A missing price, unknown rate or unavailable catalogue blocks that candidate. The application never selects a paid model, vault key, arbitrary endpoint or inference tool. It can try the other free candidate on a provider outage or rate limit. The $0 label reflects the validated inference rates. Workspace allowances and normal infrastructure metering still apply.

The guest runs the version-pinned Project HORUS CLI, its standard library subsystems, Python, Node, Git, TypeScript and the app compiler. Package egress after provisioning is limited to archive.ubuntu.com, pypi.org, files.pythonhosted.org and registry.npmjs.org. Git operations against external hosts and general network calls remain blocked even if approved. User-approved `apt install PACKAGE` extracts packages and dependencies into the workspace prefix. It does not run maintainer scripts, modify the system package database or start privileged services. Use a venv for pip. Environment changes disappear on session expiry.

The shell and tools run without privileges in private PID and mount namespaces with no new privileges, a read-only root and a 256 MiB workspace. Their joint cgroup limits are 0.9 CPU, 768 MiB RAM, no swap and 128 processes. Tools have a 90-second deadline and 2 MiB stream budget. The bridge caps PTY output at 16 MiB. Each file operation is bounded to 12 flat, non-secret filenames and 384 KiB total.

For each completed tool action, the browser compares separate SHA-256 hashes of received UTF-8 stdout and stderr and any written files. Only matching results get an RFC 8785 canonical receipt. The record contains a command digest, status and timing, with no raw output. Failures retain their exit code. A receipt checks transport integrity. It does not attest to scientific validity, hardware execution or provider identity.

## Verification

Use Node 24, pnpm 10.34.9, Python 3.12 or newer with websockets 16.0, and Chromium.

```sh
pnpm install --frozen-lockfile
bash -n infra/terminal-lab/provision.sh
bash -n infra/terminal-lab/launch.sh
python3 -B -m unittest -v tests/test_terminal_bridge.py
node --test tests/terminal-*.test.mjs
pnpm lint
pnpm exec tsc --noEmit
pnpm build
pnpm test
pnpm start --port 3105
# In a separate shell
pnpm exec playwright test tests/e2e/terminal-lab.spec.ts --project=chromium
```

The Python suite uses a real PTY on loopback. The browser suite replaces the provisioner, WSS, Zenodo and optional language model with test fixtures. For a hosted smoke test use a fresh authorized session, check tool versions, reject a proposed write, run the Python starter and verify the downloaded receipt. Never run the guest bootstrap on a workstation.

For LLVM bitcode, native Stim cross-checks and offline calibration fixtures, see the [Rust compiler and DNA-Lang examples](../tools/horus-compiler/README.md). This separate developer tool uses the Workbench compiler front end. The hosted terminal continues to provide `qal-qasm` without a Rust installation.
