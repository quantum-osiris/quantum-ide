# RC1 BLKR-02: build osiris-android on Windows with the JDK and SDK already installed.
# Owner-run. First run downloads Gradle 9.1.0 and Maven dependencies (several hundred MB)
# from services.gradle.org, Google Maven and Maven Central. Signing identities untouched:
# this builds debug variants only and installs nothing on a device.
$ErrorActionPreference = 'Stop'
$Src   = '\\wsl.localhost\Ubuntu\home\osiris\src\quantum-osiris\osiris-android'
$Work  = Join-Path $env:USERPROFILE 'src\osiris-android-build'
$Jbr   = 'C:\Program Files\Android\Android Studio\jbr'
$Sdk   = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
$Log   = Join-Path $Work 'rc1-build.log'

foreach ($p in @($Src, $Jbr, (Join-Path $Sdk 'platforms\android-36'))) {
  if (-not (Test-Path $p)) { throw "missing prerequisite: $p" }
}
New-Item -ItemType Directory -Force -Path $Work | Out-Null
# Mirror sources only; build outputs, .gradle and local.properties are excluded.
robocopy $Src $Work /MIR /XD build .gradle .idea /XF local.properties /NFL /NDL /NJH /NJS | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy failed ($LASTEXITCODE)" }
"sdk.dir=$($Sdk -replace '\\','\\')" | Set-Content -Encoding ascii (Join-Path $Work 'local.properties')

$env:JAVA_HOME = $Jbr
$env:ANDROID_HOME = $Sdk
Push-Location $Work
try {
  & .\gradlew.bat --no-daemon --version 2>&1 | Tee-Object -FilePath $Log
  & .\gradlew.bat --no-daemon :keyboard:testDebugUnitTest testDebugUnitTest assembleDebug 2>&1 | Tee-Object -Append -FilePath $Log
  if ($LASTEXITCODE -ne 0) { throw "gradle exit $LASTEXITCODE (see $Log)" }
  Get-ChildItem -Recurse -Filter *.apk -Path $Work | Where-Object FullName -like '*\outputs\apk\*' |
    ForEach-Object { $h = Get-FileHash -Algorithm SHA256 $_.FullName; "{0}  {1}" -f $h.Hash.ToLower(), $_.FullName } |
    Tee-Object -FilePath (Join-Path $Work 'APK-SHA256SUMS.txt')
} finally { Pop-Location }
