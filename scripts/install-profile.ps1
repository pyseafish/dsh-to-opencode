# opencode - DSH profile installer (Windows PowerShell 5.1 and PowerShell 7).
#
# Links this repository into a DSH profile:
#   * backs up the profile package.json once (package.json.opencode.bak)
#   * sets dependencies["opencode"] = "link:<repo path>"
#   * appends "opencode" to dsh.profile.bundles when missing
#   * creates or refreshes the node_modules\opencode junction to this repo
#   * backs up cordis.patch.yml once (cordis.patch.yml.opencode.bak) and adds or
#     merges the "opencode" plugin row (id/name/config) with targeted text
#     merging, preserving every other row and comment in the file
#   * verifies the result and prints restart instructions
#
# Idempotent; never deletes user data, never restarts or kills DSH/Electron.
# Run from anywhere:
#   powershell -ExecutionPolicy Bypass -File scripts\install-profile.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\install-profile.ps1 -Uninstall
#
# The DSH application must be fully restarted afterwards to load the plugin.
param(
  [string]$ProfilePath = 'C:\Users\Admin\.dsh\profiles\desktop',
  [string]$RepoPath = 'F:\opencode_dsh',
  [switch]$Uninstall,
  [string]$CliPath = '',
  [int]$Port = 4097,
  [string]$DefaultDirectory = '',
  [string]$StateDir = '',
  [string]$ServerHost = '127.0.0.1',
  [switch]$WhatIf
)

$ErrorActionPreference = 'Stop'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$PluginName = 'opencode'

function Say {
  param([string]$Message)
  Write-Host $Message
}

function Warn {
  param([string]$Message)
  Write-Host ('warning: ' + $Message) -ForegroundColor Yellow
}

function Fail {
  param([string]$Message)
  Write-Host ('error: ' + $Message) -ForegroundColor Red
  exit 1
}

function Trim-Tail {
  param([string]$Path)
  return $Path.TrimEnd([char]92, [char]47)
}

function Resolve-ActualTarget {
  param([string]$Base, [string]$Target)
  if ([System.IO.Path]::IsPathRooted($Target)) {
    return [System.IO.Path]::GetFullPath($Target)
  }
  return [System.IO.Path]::GetFullPath((Join-Path $Base $Target))
}

function Get-LinkTarget {
  param($Item)
  if (-not $Item.PSObject.Properties['Target']) { return '' }
  $value = $Item.Target
  if ($value -is [array]) { $value = $value[0] }
  if ($null -eq $value) { return '' }
  return [string]$value
}

function Read-Text {
  param([string]$Path)
  return [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
}

function Write-Text {
  param([string]$Path, [string]$Text)
  [System.IO.File]::WriteAllText($Path, $Text, $utf8NoBom)
}

function Quote-Yaml {
  param([string]$Value)
  return "'" + $Value.Replace("'", "''") + "'"
}

function Get-Eol {
  param([string]$Text)
  if ($Text.Contains("`r`n")) { return "`r`n" }
  return "`n"
}

# --- locate the profile and normalize paths --------------------------------
if (-not $ProfilePath) { Fail 'ProfilePath is empty' }
if (-not (Test-Path -LiteralPath $ProfilePath -PathType Container)) {
  Fail "DSH profile directory not found: $ProfilePath. Create or open the profile once, then retry."
}
$profileDir = (Get-Item -LiteralPath $ProfilePath).FullName
$manifestPath = Join-Path $profileDir 'package.json'
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
  Fail "profile manifest not found: $manifestPath"
}
$profilePatchPath = [System.IO.Path]::GetFullPath((Join-Path $profileDir 'cordis.patch.yml'))
$profilePatchExisted = Test-Path -LiteralPath $profilePatchPath -PathType Leaf

if (-not $RepoPath) { Fail 'RepoPath is empty' }
if (-not (Test-Path -LiteralPath $RepoPath -PathType Container)) {
  if (-not $Uninstall) { Fail "plugin repository not found: $RepoPath" }
  $RepoPath = [System.IO.Path]::GetFullPath($RepoPath)
} else {
  $RepoPath = (Get-Item -LiteralPath $RepoPath).FullName
}

# stateDir default: sibling of the "profiles" directory (<dsh home>/opencode-plugin)
if (-not $StateDir) {
  $profilesDir = Split-Path -Parent $profileDir
  $dshHomeGuess = Split-Path -Parent $profilesDir
  if (-not $dshHomeGuess) { $dshHomeGuess = $profileDir }
  $StateDir = Join-Path $dshHomeGuess 'opencode-plugin'
}
$StateDir = [System.IO.Path]::GetFullPath($StateDir)

# --- validate the plugin manifest (install only) ---------------------------
$depSpec = 'link:' + $RepoPath.Replace('\', '/')
if (-not $Uninstall) {
  $pluginManifestPath = Join-Path $RepoPath 'package.json'
  if (-not (Test-Path -LiteralPath $pluginManifestPath -PathType Leaf)) {
    Fail "plugin manifest not found: $pluginManifestPath"
  }
  try {
    $pluginManifest = Read-Text $pluginManifestPath | ConvertFrom-Json
  } catch {
    Fail "cannot parse plugin manifest $pluginManifestPath : $_"
  }
  $pluginName = [string]$pluginManifest.name
  if ($pluginName -ne $PluginName) {
    Fail "expected plugin name '$PluginName' but found '$pluginName' in $pluginManifestPath"
  }
  $patchRel = ''
  if ($pluginManifest.dsh -and $pluginManifest.dsh.bundle) { $patchRel = [string]$pluginManifest.dsh.bundle.patch }
  if (-not $patchRel) { Fail "plugin manifest has no dsh.bundle.patch entry: $pluginManifestPath" }
  $repoPatch = Join-Path $RepoPath $patchRel
  if (-not (Test-Path -LiteralPath $repoPatch -PathType Leaf)) {
    Fail "bundle patch file missing: $repoPatch"
  }
  if (-not (Test-Path -LiteralPath (Join-Path $RepoPath 'lib\index.js') -PathType Leaf)) {
    Fail "host module missing: " + (Join-Path $RepoPath 'lib\index.js')
  }
}

# --- load the profile manifest ---------------------------------------------
try {
  $manifestText = Read-Text $manifestPath
  $manifest = $manifestText | ConvertFrom-Json
} catch {
  Fail "cannot parse profile manifest $manifestPath : $_"
}
if ($null -eq $manifest) { Fail "profile manifest is empty: $manifestPath" }
if ($null -eq $manifest.dependencies) {
  $manifest | Add-Member -NotePropertyName dependencies -NotePropertyValue ([pscustomobject]@{}) -Force
}
if ($null -eq $manifest.dsh) {
  $manifest | Add-Member -NotePropertyName dsh -NotePropertyValue ([pscustomobject]@{}) -Force
}
if ($null -eq $manifest.dsh.profile) {
  $manifest.dsh | Add-Member -NotePropertyName profile -NotePropertyValue ([pscustomobject]@{}) -Force
}

$currentDep = ''
if ($manifest.dependencies.PSObject.Properties[$PluginName]) {
  $currentDep = [string]$manifest.dependencies.$PluginName
}
$bundles = @()
if ($manifest.dsh.profile.bundles) { $bundles = @($manifest.dsh.profile.bundles) }
$hasBundle = ($bundles -contains $PluginName)

# --- inspect the node_modules junction -------------------------------------
$modulesDir = Join-Path $profileDir 'node_modules'
$linkPath = Join-Path $modulesDir $PluginName
$linkState = 'missing'   # missing | ours | foreign | real
if (Test-Path -LiteralPath $linkPath) {
  $linkItem = Get-Item -LiteralPath $linkPath -Force
  $target = Get-LinkTarget $linkItem
  if (-not $target) {
    $linkState = 'real'
  } else {
    $actual = Resolve-ActualTarget $modulesDir $target
    if ([string]::Equals((Trim-Tail $actual), (Trim-Tail $RepoPath), [StringComparison]::OrdinalIgnoreCase)) {
      $linkState = 'ours'
    } else {
      $linkState = 'foreign'
      $linkForeignTarget = $actual
    }
  }
}

# --- plugin row text helpers ------------------------------------------------
$idLinePattern = '^-\s+id:\s*[''"]?opencode[''"]?\s*$'
$topItemPattern = '^(?:-\s|#)'

function Find-IdLineIndex {
  param([System.Collections.Generic.List[string]]$Lines)
  for ($i = 0; $i -lt $Lines.Count; $i++) {
    if ($Lines[$i] -match $idLinePattern) { return $i }
  }
  return -1
}

function Get-NextTopItemIndex {
  param([System.Collections.Generic.List[string]]$Lines, [int]$After)
  for ($j = $After; $j -lt $Lines.Count; $j++) {
    if ($Lines[$j] -match $topItemPattern) { return $j }
  }
  return $Lines.Count
}

function New-PluginBlock {
  $lines = New-Object System.Collections.Generic.List[string]
  $lines.Add('- id: opencode')
  $lines.Add('  name: opencode')
  $lines.Add('  config:')
  $lines.Add('    cliPath: ' + (Quote-Yaml $CliPath))
  $lines.Add('    port: ' + [string]$Port)
  $lines.Add('    autoStart: true')
  $lines.Add('    profilePatchPath: ' + (Quote-Yaml $profilePatchPath))
  $lines.Add('    stateDir: ' + (Quote-Yaml $StateDir))
  $lines.Add("    keyMap: '{""minimax-cn"":""MINIMAX_CN_API_KEY""}'")
  $lines.Add("    keySources: '{}'")
  $lines.Add('    defaultDirectory: ' + (Quote-Yaml $DefaultDirectory))
  $lines.Add('    serverHost: ' + (Quote-Yaml $ServerHost))
  return $lines
}

function Merge-PluginRow {
  param([string]$Text, [System.Collections.Generic.List[string]]$Block)
  if (-not $Text) { $Text = '' }
  $eol = Get-Eol $Text
  $lines = New-Object System.Collections.Generic.List[string]
  foreach ($l in [regex]::Split($Text, "\r?\n")) { $lines.Add($l) }
  # a lone "[]" placeholder is equivalent to an empty sequence; drop it on insert
  $idIndex = Find-IdLineIndex $lines
  if ($idIndex -ge 0) {
    $end = Get-NextTopItemIndex $lines ($idIndex + 1)
    while ($end -gt $idIndex -and $lines[$end - 1].Trim() -eq '') { $end-- }
    $out = New-Object System.Collections.Generic.List[string]
    for ($k = 0; $k -lt $idIndex; $k++) { $out.Add($lines[$k]) }
    foreach ($b in $Block) { $out.Add($b) }
    if ($end -lt $lines.Count -and $lines[$end].Trim() -ne '') { $out.Add('') }
    for ($k = $end; $k -lt $lines.Count; $k++) { $out.Add($lines[$k]) }
    return ($out -join $eol)
  }
  $out = New-Object System.Collections.Generic.List[string]
  foreach ($l in $lines) { $out.Add($l) }
  while ($out.Count -gt 0 -and $out[$out.Count - 1].Trim() -eq '') { $out.RemoveAt($out.Count - 1) }
  if ($out.Count -eq 1 -and $out[0].Trim() -eq '[]') { $out.Clear() }
  if ($out.Count -gt 0) { $out.Add('') }
  foreach ($b in $Block) { $out.Add($b) }
  return ($out -join $eol) + $eol
}

function Remove-PluginRow {
  param([string]$Text)
  if (-not $Text) { return $Text }
  $eol = Get-Eol $Text
  $lines = New-Object System.Collections.Generic.List[string]
  foreach ($l in [regex]::Split($Text, "\r?\n")) { $lines.Add($l) }
  $idIndex = Find-IdLineIndex $lines
  if ($idIndex -lt 0) { return $Text }
  $end = Get-NextTopItemIndex $lines ($idIndex + 1)
  while ($end -gt $idIndex -and $lines[$end - 1].Trim() -eq '') { $end-- }
  $out = New-Object System.Collections.Generic.List[string]
  for ($k = 0; $k -lt $idIndex; $k++) { $out.Add($lines[$k]) }
  while ($out.Count -gt 0 -and $out[$out.Count - 1].Trim() -eq '') { $out.RemoveAt($out.Count - 1) }
  $tailStart = $end
  while ($tailStart -lt $lines.Count -and $lines[$tailStart].Trim() -eq '') { $tailStart++ }
  if ($out.Count -gt 0 -and $tailStart -lt $lines.Count) { $out.Add('') }
  for ($k = $tailStart; $k -lt $lines.Count; $k++) { $out.Add($lines[$k]) }
  return ($out -join $eol)
}

function Test-RowPresent {
  param([string]$Text)
  if (-not $Text) { return $false }
  return [regex]::IsMatch($Text, '(?m)' + $idLinePattern)
}

function Get-RowCount {
  param([string]$Text)
  if (-not $Text) { return 0 }
  return [regex]::Matches($Text, '(?m)' + $idLinePattern).Count
}

# --- backups ----------------------------------------------------------------
$manifestBackup = $manifestPath + '.opencode.bak'
$patchBackup = $profilePatchPath + '.opencode.bak'

function Ensure-Backup {
  param([string]$Source, [string]$Backup)
  if (-not (Test-Path -LiteralPath $Source -PathType Leaf)) { return $false }
  if (Test-Path -LiteralPath $Backup) { return $false }
  if ($WhatIf) { Say ("[whatif] would back up " + $Source + " to " + $Backup); return $true }
  Copy-Item -LiteralPath $Source -Destination $Backup -Force
  Say ("backup: " + $Backup)
  return $true
}

# ===========================================================================
# UNINSTALL
# ===========================================================================
if ($Uninstall) {
  Say ("profile: " + $profileDir)
  Say ("plugin:  " + $RepoPath)
  Say ("patch:   " + $profilePatchPath)

  $depNeedsRemove = ($currentDep -ne '')
  $depMatches = ($currentDep -eq $depSpec)
  if ($depNeedsRemove -and -not $depMatches) {
    Warn ("dependencies.opencode is '" + $currentDep + "', not '" + $depSpec + "'; leaving it alone.")
    $depNeedsRemove = $false
  }
  $bundleNeedsRemove = $hasBundle

  $patchText = ''
  if ($profilePatchExisted) { $patchText = Read-Text $profilePatchPath }
  $rowPresent = Test-RowPresent $patchText
  $linkNeedsRemove = ($linkState -eq 'ours')
  if ($linkState -eq 'real') { Warn ("refusing to remove non-link path: " + $linkPath + " (remove it manually if it is stale).") }
  if ($linkState -eq 'foreign') { Warn ("junction points at " + $linkForeignTarget + " instead of " + $RepoPath + "; leaving it alone.") }

  if (-not $depNeedsRemove -and -not $bundleNeedsRemove -and -not $rowPresent -and -not $linkNeedsRemove) {
    Say 'nothing to uninstall: the profile does not reference opencode.'
    exit 0
  }
  if ($WhatIf) {
    if ($depNeedsRemove) { Say '[whatif] would remove dependencies.opencode' }
    if ($bundleNeedsRemove) { Say '[whatif] would remove opencode from dsh.profile.bundles' }
    if ($rowPresent) { Say '[whatif] would remove the opencode row from cordis.patch.yml' }
    if ($linkNeedsRemove) { Say ('[whatif] would remove junction ' + $linkPath) }
    Say '[whatif] no files were changed'
    exit 0
  }

  if ($depNeedsRemove -or $bundleNeedsRemove) { [void](Ensure-Backup $manifestPath $manifestBackup) }
  if ($rowPresent) { [void](Ensure-Backup $profilePatchPath $patchBackup) }

  # 1. remove the plugin row (targeted text removal; other rows/comments stay)
  if ($rowPresent) {
    $newPatchText = Remove-PluginRow $patchText
    Write-Text $profilePatchPath $newPatchText
    Say 'cordis.patch.yml: removed the opencode row'
  }

  # 2. remove our junction
  if ($linkNeedsRemove) {
    try {
      [System.IO.Directory]::Delete($linkPath)
    } catch {
      Fail ('cannot remove existing junction ' + $linkPath + ': ' + $_)
    }
    Say ('junction: removed ' + $linkPath)
  }

  # 3. update the manifest
  if ($depNeedsRemove) {
    $manifest.dependencies.PSObject.Properties.Remove($PluginName)
    Say 'dependency: removed opencode'
  }
  $nextBundles = @()
  if ($bundleNeedsRemove) {
    $nextBundles = @($bundles | Where-Object { $_ -ne $PluginName })
    Say 'bundle: removed opencode from dsh.profile.bundles'
  } else {
    $nextBundles = $bundles
  }
  if ($depNeedsRemove -or $bundleNeedsRemove) {
    if ($bundleNeedsRemove) {
      $manifest.dsh.profile | Add-Member -NotePropertyName bundles -NotePropertyValue $nextBundles -Force
    }
    $json = $manifest | ConvertTo-Json -Depth 32
    try { $null = $json | ConvertFrom-Json } catch { Fail "refusing to write invalid JSON to $manifestPath : $_" }
    try { Write-Text $manifestPath ($json + [Environment]::NewLine) } catch { Fail "cannot write $manifestPath : $_" }
    Say 'manifest: updated'
  }

  # 4. verify
  try {
    $verify = Read-Text $manifestPath | ConvertFrom-Json
    $verifyText = Read-Text $profilePatchPath
  } catch {
    Fail "verification failed: cannot re-read the profile files. Restore from $manifestBackup / $patchBackup and retry."
  }
  if ($verify.dependencies -and $verify.dependencies.PSObject.Properties[$PluginName]) {
    Fail "verification failed: dependencies.opencode still present. Restore from $manifestBackup and retry."
  }
  $verifyBundles = @()
  if ($verify.dsh -and $verify.dsh.profile -and $verify.dsh.profile.bundles) { $verifyBundles = @($verify.dsh.profile.bundles) }
  if ($verifyBundles -contains $PluginName) {
    Fail "verification failed: opencode still in dsh.profile.bundles. Restore from $manifestBackup and retry."
  }
  if (Test-RowPresent $verifyText) {
    Fail "verification failed: opencode row still in cordis.patch.yml. Restore from $patchBackup and retry."
  }
  if (Test-Path -LiteralPath $linkPath) {
    Fail "verification failed: junction still exists at $linkPath."
  }
  Say ''
  Say 'Uninstall complete. The state directory (server.json, etc.) was left in place:'
  Say ('  ' + $StateDir)
  Say 'Restart DeepSeek Harness completely so the plugin is unloaded.'
  Say 'To restore the pre-install profile files, copy:'
  Say ('  ' + $manifestBackup + ' -> ' + $manifestPath)
  Say ('  ' + $patchBackup + ' -> ' + $profilePatchPath)
  exit 0
}

# ===========================================================================
# INSTALL
# ===========================================================================
Say ("profile: " + $profileDir)
Say ("plugin:  " + $RepoPath)
Say ("patch:   " + $profilePatchPath)
Say ("state:   " + $StateDir)

$depNeedsSet = ($currentDep -ne $depSpec)
$bundleNeedsAdd = (-not $hasBundle)
$linkNeedsCreate = ($linkState -eq 'missing' -or $linkState -eq 'foreign')
if ($linkState -eq 'real') {
  Fail "refusing to replace existing non-link path: $linkPath. Remove it manually if it is stale."
}

$patchText = ''
if ($profilePatchExisted) { $patchText = Read-Text $profilePatchPath }
$rowPresent = Test-RowPresent $patchText
$block = New-PluginBlock
if ($rowPresent) {
  # existing row (installed earlier or saved from the UI): keep the user's config untouched
  $newPatchText = $patchText
} else {
  $newPatchText = Merge-PluginRow $patchText $block
}
$patchNeedsWrite = (-not $rowPresent)
$rowCount = Get-RowCount $newPatchText
if ($rowCount -ne 1) {
  Fail ("refusing to write cordis.patch.yml: found " + $rowCount + " opencode rows after merge; fix the file manually.")
}

if ($depNeedsSet) { Say ("dependency: opencode -> " + $depSpec) } else { Say 'dependency: already points at this repository' }
if ($bundleNeedsAdd) { Say 'bundle: add opencode to dsh.profile.bundles' } else { Say 'bundle: already enabled' }
if ($linkState -eq 'ours') { Say 'junction: already linked' }
if ($linkState -eq 'foreign') { Say ('junction: refresh ' + $linkPath + ' (was ' + $linkForeignTarget + ')') }
if ($linkState -eq 'missing') { Say ('junction: create ' + $linkPath) }
if ($rowPresent) { Say 'cordis.patch.yml: opencode row present; leaving its config untouched' } else { Say 'cordis.patch.yml: append opencode row' }

if ($WhatIf) {
  Say ("[whatif] would back up manifest to " + $manifestBackup + " (only if no backup exists)")
  Say ("[whatif] would back up cordis.patch.yml to " + $patchBackup + " (only if no backup exists)")
  Say ("[whatif] would " + $(if ($linkNeedsCreate) { 'create/refresh' } else { 'keep' }) + " junction " + $linkPath)
  if ($depNeedsSet -or $bundleNeedsAdd) { Say '[whatif] would update dependencies and dsh.profile.bundles' } else { Say '[whatif] manifest already up to date' }
  if ($patchNeedsWrite) { Say '[whatif] would write the opencode row in cordis.patch.yml' } else { Say '[whatif] cordis.patch.yml already up to date' }
  Say '[whatif] no files were changed'
  exit 0
}

# --- back up before modifying ----------------------------------------------
[void](Ensure-Backup $manifestPath $manifestBackup)
if ($patchNeedsWrite -or -not $profilePatchExisted) {
  if ($profilePatchExisted) {
    [void](Ensure-Backup $profilePatchPath $patchBackup)
  } elseif (Test-Path -LiteralPath $patchBackup) {
    Say ("backup: keeping existing " + $patchBackup)
  }
}

# --- state dir --------------------------------------------------------------
if (-not (Test-Path -LiteralPath $StateDir -PathType Container)) {
  try { New-Item -ItemType Directory -Force -Path $StateDir | Out-Null } catch { Fail ('cannot create state directory ' + $StateDir + ': ' + $_) }
  Say ('state: created ' + $StateDir)
}

# --- create or refresh the junction ----------------------------------------
if (-not (Test-Path -LiteralPath $modulesDir -PathType Container)) {
  New-Item -ItemType Directory -Force -Path $modulesDir | Out-Null
}
if ($linkState -eq 'foreign') {
  try {
    [System.IO.Directory]::Delete($linkPath)
  } catch {
    Fail ('cannot remove existing junction ' + $linkPath + ': ' + $_)
  }
}
if ($linkNeedsCreate) {
  try {
    New-Item -ItemType Junction -Path $linkPath -Target $RepoPath | Out-Null
  } catch {
    Fail ('cannot create junction from ' + $linkPath + ' to ' + $RepoPath + ': ' + $_)
  }
  Say ('junction: ' + $(if ($linkState -eq 'foreign') { 'refreshed ' } else { 'created ' }) + $linkPath)
}

# --- write the patched manifest --------------------------------------------
if ($depNeedsSet -or $bundleNeedsAdd) {
  $manifest.dependencies | Add-Member -NotePropertyName $PluginName -NotePropertyValue $depSpec -Force
  $nextBundles = @($bundles)
  if ($bundleNeedsAdd) { $nextBundles += $PluginName }
  $manifest.dsh.profile | Add-Member -NotePropertyName bundles -NotePropertyValue $nextBundles -Force
  $json = $manifest | ConvertTo-Json -Depth 32
  try { $null = $json | ConvertFrom-Json } catch { Fail "refusing to write invalid JSON to $manifestPath : $_" }
  try { Write-Text $manifestPath ($json + [Environment]::NewLine) } catch { Fail "cannot write $manifestPath : $_" }
  Say 'manifest: updated'
} else {
  Say 'manifest: already up to date'
}

# --- write the plugin row ---------------------------------------------------
if ($patchNeedsWrite) {
  try {
    Write-Text $profilePatchPath $newPatchText
  } catch {
    Fail "cannot write $profilePatchPath : $_"
  }
  Say 'cordis.patch.yml: updated'
} else {
  Say 'cordis.patch.yml: already up to date'
}

# --- verify the result ------------------------------------------------------
try {
  $verify = Read-Text $manifestPath | ConvertFrom-Json
  $verifyPatch = Read-Text $profilePatchPath
} catch {
  Fail "verification failed: cannot re-read the profile files. Restore from $manifestBackup / $patchBackup and retry."
}
$verifyDep = ''
if ($verify.dependencies -and $verify.dependencies.PSObject.Properties[$PluginName]) {
  $verifyDep = [string]$verify.dependencies.$PluginName
}
if ($verifyDep -ne $depSpec) {
  Fail "verification failed: dependency not set. Restore from $manifestBackup and retry."
}
$verifyBundles = @()
if ($verify.dsh -and $verify.dsh.profile -and $verify.dsh.profile.bundles) { $verifyBundles = @($verify.dsh.profile.bundles) }
if ($verifyBundles -notcontains $PluginName) {
  Fail "verification failed: bundle not enabled. Restore from $manifestBackup and retry."
}
if (-not (Test-Path -LiteralPath $linkPath -PathType Container)) {
  Fail "verification failed: junction missing. Restore from $manifestBackup and retry."
}
$verifyItem = Get-Item -LiteralPath $linkPath -Force
$verifyTarget = Get-LinkTarget $verifyItem
if (-not $verifyTarget) {
  Fail "verification failed: $linkPath is not a junction anymore."
}
$actual = Resolve-ActualTarget $modulesDir $verifyTarget
if (-not [string]::Equals((Trim-Tail $actual), (Trim-Tail $RepoPath), [StringComparison]::OrdinalIgnoreCase)) {
  Fail "verification failed: junction points at $actual instead of $RepoPath. Restore from $manifestBackup and retry."
}
$verifyRowCount = Get-RowCount $verifyPatch
if ($verifyRowCount -ne 1) {
  Fail "verification failed: expected exactly one opencode row in cordis.patch.yml, found $verifyRowCount. Restore from $patchBackup and retry."
}
foreach ($needle in @('profilePatchPath:', 'stateDir:', 'keyMap:', 'keySources:', 'defaultDirectory:', 'serverHost:', 'cliPath:', 'autoStart:')) {
  if (-not $verifyPatch.Contains($needle)) {
    Fail "verification failed: cordis.patch.yml is missing '$needle'. Restore from $patchBackup and retry."
  }
}
if ($patchNeedsWrite -and -not $verifyPatch.Contains((Quote-Yaml $profilePatchPath))) {
  Fail "verification failed: profilePatchPath does not match $profilePatchPath. Restore from $patchBackup and retry."
}

Say ''
Say 'Done. The profile is configured, but the opencode plugin only loads after a full restart:'
Say '  1. Quit DeepSeek Harness completely (close every window; also quit the tray icon).'
Say '     Closing a window is not enough - all DeepSeek Harness processes must exit.'
Say '  2. Start DeepSeek Harness again.'
Say '  3. Open the opencode panel in the sidebar or Settings -> opencode.'
Say ''
Say 'Backups (kept once; restore by copying back):'
Say ('  ' + $manifestBackup + ' -> ' + $manifestPath)
Say ('  ' + $patchBackup + ' -> ' + $profilePatchPath)
Say ("profile: " + $profileDir)
exit 0
