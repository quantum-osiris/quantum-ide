# RC1 BLKR-03: let WSL reach the Windows Ollama service on loopback, and size WSL to the host.
# Owner-run. Backs up .wslconfig, changes only the two keys below, and does NOT restart WSL:
# run `wsl --shutdown` yourself once nothing in WSL is running.
#
# Measured 2026-12-01: host RAM 15.4 GB total, ~0.2 GB free with WSL at memory=14GB.
# A 16 GB WSL allocation is impossible on this host; the GPU model runs in the Windows
# Ollama process, so WSL needs less, not more.
param([int]$WslMemoryGB = 10, [switch]$PullModels)
$ErrorActionPreference = 'Stop'
$cfg = Join-Path $env:USERPROFILE '.wslconfig'
$bak = "$cfg.rc1-backup-$(Get-Date -Format yyyyMMddHHmmss)"
Copy-Item $cfg $bak
$lines = Get-Content $cfg
function Set-Key($lines, $key, $value) {
  $out = @(); $done = $false; $inWsl2 = $false
  foreach ($l in $lines) {
    if ($l -match '^\s*\[(.+)\]') { if ($inWsl2 -and -not $done) { $out += "$key=$value"; $done = $true }; $inWsl2 = ($Matches[1] -eq 'wsl2') }
    if ($inWsl2 -and $l -match "^\s*$key\s*=") { $out += "$key=$value"; $done = $true; continue }
    $out += $l
  }
  if (-not $done) { $out += "$key=$value" }
  return $out
}
$lines = Set-Key $lines 'memory' "${WslMemoryGB}GB"
$lines = Set-Key $lines 'networkingMode' 'mirrored'   # WSL 127.0.0.1 == Windows 127.0.0.1; Ollama stays loopback-only
$lines | Set-Content -Encoding utf8 $cfg
Write-Host "backup: $bak"; Compare-Object (Get-Content $bak) (Get-Content $cfg) | Format-Table -AutoSize

$ollama = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'
& $ollama --version
if ($PullModels) {
  # ~0.8 GB and ~4.7 GB. Only with -PullModels.
  & $ollama pull gemma3:1b
  & $ollama pull qwen2.5-coder:7b
}
& $ollama list
Write-Host 'Next: close WSL work, run `wsl --shutdown`, reopen, then in WSL: curl -s http://127.0.0.1:11434/api/version'
