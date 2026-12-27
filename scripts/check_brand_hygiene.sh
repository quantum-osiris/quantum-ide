#!/usr/bin/env bash
# Brand & SYS-024 Evidence Hygiene Gate for quantum-ide (Quantum Agent Lab).
# Blocks `.sh1ft`, `10.1234/`, `mock-zenodo-`, and SYS-024 quarantined/retracted constants
# (`phi_estimation = 0.782`, `theta_lock`, `136-bit negentropy`, `0.7734`, `11D-CRSM`, `WardenClyffe`)
# across active production routes, workbench, HORUS, planner, and quantum-engine modules,
# while permitting explicit forensic/errata/prospective-control allowlist files.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET_DIR="${1:-$REPO_ROOT}"

HARD_MOCK_REGEX='(10\.1234/|mock-zenodo-)'
BRAND_AND_SYS024_REGEX='(\.sh1ft|10\.1234/|mock-zenodo-|phi_estimation[[:space:]]*=[[:space:]]*0\.782|\btheta_lock\b|136-bit[[:space:]]+negentropy|\b0\.7734\b|\b11D-CRSM\b|\bWardenClyffe\b)'

is_allowlisted_path() {
  local rel="$1"
  case "$rel" in
    lib/forensics*|*ERRATA*|*errata*|tests/audit-*|tests/*)
      return 0
      ;;
    lib/quantum/tau-family.ts)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

is_allowlisted_line() {
  local rel="$1"
  local line="$2"
  if [[ "$rel" == "lib/quantum/workspace-data.ts" ]]; then
    if [[ "$line" == *"Previously hypothesized"* || "$line" == *"Legacy 51.843"* || "$line" == *"Workspace cutover active: all legacy .sh1ft"* ]]; then
      return 0
    fi
  fi
  return 1
}

violations=0

check_file() {
  local abs_file="$1"
  local rel_file="${abs_file#"$TARGET_DIR"/}"

  if [[ "$rel_file" != tests/* ]]; then
    while IFS=: read -r lineno content; do
      [[ -z "$lineno" ]] && continue
      echo "[BRAND-HYGIENE][MOCK-DOI] ${rel_file}:${lineno}: ${content}" >&2
      violations=$((violations + 1))
    done < <(grep -nHE "$HARD_MOCK_REGEX" "$abs_file" | cut -d: -f2- || true)
  fi

  if is_allowlisted_path "$rel_file"; then
    return 0
  fi

  while IFS= read -r hit; do
    [[ -z "$hit" ]] && continue
    local lineno="${hit%%:*}"
    local content="${hit#*:}"
    if is_allowlisted_line "$rel_file" "$content"; then
      continue
    fi
    echo "[BRAND-HYGIENE][VIOLATION] ${rel_file}:${lineno}: ${content}" >&2
    violations=$((violations + 1))
  done < <(grep -niE "$BRAND_AND_SYS024_REGEX" "$abs_file" || true)
}

if [[ "$TARGET_DIR" != "$REPO_ROOT" ]]; then
  while IFS= read -r -d '' f; do
    check_file "$f"
  done < <(find "$TARGET_DIR" -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.js' -o -name '*.mjs' -o -name '*.py' -o -name '*.json' -o -name '*.md' -o -name '*.css' \) -print0)
else
  while IFS= read -r -d '' f; do
    if grep -nE "$HARD_MOCK_REGEX" "$f" >/dev/null 2>&1; then
      grep -nHE "$HARD_MOCK_REGEX" "$f" >&2
      violations=$((violations + 1))
    fi
  done < <(find "$REPO_ROOT/app" "$REPO_ROOT/components" "$REPO_ROOT/lib" "$REPO_ROOT/public" "$REPO_ROOT/osiris" -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.js' -o -name '*.mjs' -o -name '*.py' -o -name '*.json' \) -print0 2>/dev/null)

  ACTIVE_PATHS=(
    "app/layout.tsx"
    "app/page.tsx"
    "app/workspace"
    "app/verify"
    "app/horus"
    "app/ide-platform"
    "components/navigation.tsx"
    "components/mobile-nav.tsx"
    "components/workbench"
    "components/horus"
    "lib/quantum"
    "lib/horus"
    "lib/osiris/plan.ts"
    "osiris/planner.py"
    "public"
  )
  for p in "${ACTIVE_PATHS[@]}"; do
    target="$REPO_ROOT/$p"
    [[ ! -e "$target" ]] && continue
    if [[ -f "$target" ]]; then
      check_file "$target"
    else
      while IFS= read -r -d '' f; do
        check_file "$f"
      done < <(find "$target" -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.js' -o -name '*.mjs' -o -name '*.py' -o -name '*.json' -o -name '*.css' \) -print0)
    fi
  done
fi

if [[ "$violations" -gt 0 ]]; then
  echo "[FATAL] Brand/SYS-024 hygiene gate detected ${violations} violation(s)." >&2
  exit 1
fi

echo "[OK] Brand & SYS-024 hygiene check passed (${TARGET_DIR})."
