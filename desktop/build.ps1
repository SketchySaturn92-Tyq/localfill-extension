$ErrorActionPreference = 'Stop'
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
  throw "C# compiler not found at $csc"
}

$outExe = Join-Path $PSScriptRoot 'LocalFill.exe'
$src = Join-Path $PSScriptRoot 'Program.cs'

& $csc /nologo /optimize+ /target:winexe /out:$outExe `
  /r:System.dll `
  /r:System.Drawing.dll `
  /r:System.Windows.Forms.dll `
  /r:System.Web.Extensions.dll `
  $src

if ($LASTEXITCODE -ne 0) {
  throw "Compilation failed with exit code $LASTEXITCODE"
}

Write-Host "Built: $outExe"
