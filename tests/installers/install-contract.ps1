$ErrorActionPreference = 'Stop'
$repositoryRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$installer = Join-Path $repositoryRoot 'installers\install.ps1'
. $installer -LibraryOnly

function Assert-Equal($actual, $expected, $label) {
  if ($actual -ne $expected) { throw "${label}: expected '$expected', got '$actual'" }
}
function Assert-Throws([scriptblock]$action, [string]$expectedMessage, [string]$label) {
  try { & $action; throw "${label}: expected exception '$expectedMessage'" }
  catch { if ($_.Exception.Message -notlike "*$expectedMessage*") { throw } }
}

$digest = 'a' * 64
$release = [pscustomobject]@{
  tag_name = 'v0.1.1'
  draft = $false
  prerelease = $false
  assets = @([pscustomobject]@{
    name = 'tyrant-engine-0.1.1-windows-x64.zip'
    browser_download_url = 'https://github.com/thienty1207/Tyranitar/releases/download/v0.1.1/tyrant-engine-0.1.1-windows-x64.zip'
    digest = "sha256:$digest"
    state = 'uploaded'
  })
}
$asset = Get-TyrantReleaseAsset $release
Assert-Equal $asset.version '0.1.1' 'version'
Assert-Equal $asset.sha256 $digest 'digest'
Assert-Equal (Test-TyrantArchiveEntry 'src/index.ts') $true 'safe path'
Assert-Equal (Test-TyrantArchiveEntry '../outside') $false 'traversal path'
$draft = [pscustomobject]@{ tag_name = $release.tag_name; draft = $true; prerelease = $false; assets = $release.assets }
Assert-Throws { Get-TyrantReleaseAsset $draft } 'release_not_published' 'draft release'

$installerRoot = Join-Path ([IO.Path]::GetTempPath()) "tyrant-installer-contract-$([guid]::NewGuid().ToString('N'))"
try {
  $InstallRoot = $installerRoot
  $versionsPath = Join-Path $installerRoot 'versions'
  $oldRoot = Join-Path $versionsPath '0.1.2'
  $newRoot = Join-Path $versionsPath '0.1.2-generation-test'
  foreach ($root in @($oldRoot, $newRoot)) {
    New-Item -ItemType Directory -Path $root -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $root 'package.json') -Value '{"name":"tyrant-engine","version":"0.1.2"}' -NoNewline
    $receipt = [pscustomobject]@{ schema_version = 1; version = '0.1.2'; asset_name = 'tyrant-engine-0.1.2-windows-x64.zip'; sha256 = $digest }
    Set-Content -LiteralPath (Join-Path $root '.tyrant-release.json') -Value ($receipt | ConvertTo-Json -Compress) -NoNewline
  }
  Set-TyrantActiveRoot $oldRoot
  Set-TyrantActiveRoot $newRoot
  Assert-Equal ((Get-Content -LiteralPath (Join-Path $installerRoot 'current.txt') -Raw).Trim()) ([IO.Path]::GetFullPath($newRoot)) 'atomic generation pointer replacement'
  Assert-Equal (Test-Path -LiteralPath $oldRoot -PathType Container) $true 'prior generation retained for running readers'
  Assert-Equal ((Get-ChildItem -LiteralPath $installerRoot -Filter '*.bak' -File).Count) 0 'activation backup cleanup'
  $shimUnix = Join-Path $installerRoot 'shim-unix.cmd'
  $shimWindows = Join-Path $installerRoot 'shim-windows.cmd'
  [IO.File]::WriteAllText($shimUnix, "@echo off`necho Tyrant`n")
  [IO.File]::WriteAllText($shimWindows, "@echo off`r`necho Tyrant`r`n")
  Assert-Equal (Test-TyrantEquivalentShim $shimUnix $shimWindows) $true 'matching shim with Windows line endings'
  [IO.File]::WriteAllText($shimWindows, "@echo off`r`necho user-modified`r`n")
  Assert-Equal (Test-TyrantEquivalentShim $shimUnix $shimWindows) $false 'modified shim is not equivalent'
} finally {
  Remove-Item -LiteralPath $installerRoot -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Output 'Installer contract checks passed.'
