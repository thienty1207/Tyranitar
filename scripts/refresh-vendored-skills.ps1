$ErrorActionPreference = 'Stop'

$repositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$bun = Get-Command bun -ErrorAction SilentlyContinue
if (-not $bun) { throw 'bun_not_detected' }

& $bun.Source run (Join-Path $PSScriptRoot 'refresh-vendored-skills.ts')
if ($LASTEXITCODE -ne 0) { throw 'skill_refresh_failed' }

Write-Output "Refreshed vendored upstream skills in $repositoryRoot"
