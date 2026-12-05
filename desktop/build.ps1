$ErrorActionPreference = 'Stop'
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
  throw "C# compiler not found at $csc"
}

$outExe = Join-Path $PSScriptRoot 'LocalFill.exe'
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

Write-Host "Built: $outExe"
