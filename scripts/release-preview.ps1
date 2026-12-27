param()
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
function Invoke-Checked {
    param([string]$Executable, [string[]]$CommandArgs)
    Write-Host ('>>> ' + $Executable + ' ' + ($CommandArgs -join ' ')) -ForegroundColor Cyan
    & $Executable @CommandArgs
    if ($LASTEXITCODE -ne 0) { throw ('Command failed with exit code ' + $LASTEXITCODE + ': ' + $Executable) }
}
Write-Host '=== Work Hours Preview Release ===' -ForegroundColor Cyan
Invoke-Checked 'npm.cmd' @('run','check:syntax')
Invoke-Checked 'npm.cmd' @('test')
Invoke-Checked 'npm.cmd' @('run','prepare:preview')
Invoke-Checked 'npx.cmd' @('wrangler','d1','migrations','apply','work-hours-licenses-preview','--remote','--config','wrangler.preview.toml')
Invoke-Checked 'npx.cmd' @('wrangler','deploy','--config','wrangler.preview.toml')
$env:PREVIEW_URL = 'https://work-hours-preview.itsheco3.workers.dev'
Invoke-Checked 'node.exe' @('scripts/smoke-preview.mjs')
Invoke-Checked 'npm.cmd' @('run','android:sync')
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
$env:Path = $env:JAVA_HOME + '\bin;' + $env:Path
Push-Location (Join-Path $root 'android')
try {
    & '.\gradlew.bat' 'clean' 'assembleDebug'
    if ($LASTEXITCODE -ne 0) { throw ('Android build failed with exit code ' + $LASTEXITCODE) }
}
finally { Pop-Location }
$apk = Join-Path $root 'android\app\build\outputs\apk\debug\app-debug.apk'
if (-not (Test-Path $apk)) { throw 'APK output was not created.' }
$delivery = 'C:\Users\H\Desktop\Work Hours APK'
New-Item -ItemType Directory -Path $delivery -Force | Out-Null
$stamp = Get-Date -Format 'yyyy-MM-dd-HHmm'
$destination = Join-Path $delivery ('Work-Hours-preview-' + $stamp + '.apk')
Copy-Item $apk $destination -Force
$info = Get-Item $destination
Write-Host 'RELEASE COMPLETE' -ForegroundColor Green
Write-Host ('Preview: ' + $env:PREVIEW_URL)
Write-Host ('APK: ' + $destination)
Write-Host ('APK size: ' + $info.Length + ' bytes')
