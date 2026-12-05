$ErrorActionPreference = 'Stop'
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
  throw "C# compiler not found at $csc"
}

$outExe = Join-Path $PSScriptRoot 'LocalFill.exe'
$hostExe = Join-Path $PSScriptRoot 'LocalFillHost.exe'
$src = Join-Path $PSScriptRoot 'Program.cs'
$ico = Join-Path $PSScriptRoot 'lightning.ico'

$icoArg = if (Test-Path $ico) { "/win32icon:$ico" } else { "" }

& $csc /nologo /optimize+ /target:winexe /out:$outExe $icoArg `
  /r:System.dll `
  /r:System.Drawing.dll `
  /r:System.Windows.Forms.dll `
  /r:System.Web.Extensions.dll `
  $src

if ($LASTEXITCODE -ne 0) {
  throw "Compilation failed with exit code $LASTEXITCODE"
}

& $csc /nologo /optimize+ /target:winexe /define:NATIVE_HOST_ONLY /out:$hostExe `
  /r:System.dll `
  /r:System.Drawing.dll `
  /r:System.Windows.Forms.dll `
  /r:System.Web.Extensions.dll `
  $src

if ($LASTEXITCODE -ne 0) {
  throw "Host compilation failed with exit code $LASTEXITCODE"
}

$dataDir = Join-Path $env:LOCALAPPDATA 'LocalFill'
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
$manifestPath = Join-Path $dataDir 'com.localfill.host.json'
$manifestObj = @{
  name = 'com.localfill.host'
  description = 'LocalFill Desktop Shared Vault Native Messaging Host'
  path = $hostExe
  type = 'stdio'
  allowed_origins = @(
    'chrome-extension://dcoefhfgoocgnagigeelemalnhajgini/'
  )
} | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($manifestPath, $manifestObj, [System.Text.UTF8Encoding]::new($false))

foreach ($regBase in @(
  'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.localfill.host',
  'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.localfill.host'
)) {
  New-Item -Path $regBase -Force | Out-Null
  Set-ItemProperty -Path $regBase -Name '(Default)' -Value $manifestPath
}

Write-Host "Built: $outExe and $hostExe (registered com.localfill.host)"
