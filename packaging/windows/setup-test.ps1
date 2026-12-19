# Portable contract tests: run with pwsh -NoProfile -File packaging/windows/setup-test.ps1
param([switch]$PolicyOnly)
$ErrorActionPreference = 'Stop'
function Check($condition, $message) { if (!$condition) { throw $message } }
function Reject([scriptblock]$action) {
    try { & $action } catch { return }
    throw "Expected rejection: $action"
}
$path = Join-Path $PSScriptRoot 'setup.ps1'
Check (Test-Path $path) 'Missing setup.ps1'
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$null, [ref]$errors)
Check (!$errors) "$errors"
# Load only definitions. Never invoke Windows setup on the test host.
foreach ($node in $ast.EndBlock.Statements) {
    if ($node -is [System.Management.Automation.Language.FunctionDefinitionAst]) {
        . ([scriptblock]::Create($node.Extent.Text))
    }
}
Check ((New-Policy 'S-1-5-21-1-2-3-1001' @() | ConvertFrom-Json).packages.Count -eq 0) 'Default deny'
$sid = 'S-1-5-21-1-2-3-1001'
$p = New-Policy $sid @('winget:Vendor.App','choco:id') | ConvertFrom-Json
Check ($p.sid -eq $sid -and ($p.packages -join ',') -ceq 'winget:Vendor.App,choco:id') 'Explicit policy'
Reject { New-Policy 'S-1-5-18' @() }
foreach ($bad in 'choco:ALL','winget:Foo','winget:x..y','cmd:foo','choco:-x',"choco:id`n",'winget:A.B /x') {
    Reject { New-Policy $sid @($bad) }
}

Check-Target 'https://fleet.example:8443' 'pc-1'
Reject { Check-Target 'https://fleet.example/path' 'pc' }
Reject { Check-Target 'https://fleet.example' 'pc --apply' }
if ($PolicyOnly) { return }
# Real detached signatures, ephemeral keys and local fixtures only.
$work = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
$gpg = (Get-Command gpg -CommandType Application | Select-Object -First 1).Source
try {
    $null = New-Item -ItemType Directory -Path $work
    if ($env:OS -ne 'Windows_NT') { chmod 700 $work }
    $opts = @('--no-options','--homedir',$work,'--batch','--pinentry-mode','loopback','--passphrase','fixture')
    & $gpg @opts --quick-gen-key fixture ed25519 sign 1d
    Check ($LASTEXITCODE -eq 0) 'Fixture key generation failed'
    $pin = ((& $gpg @opts --with-colons --list-keys | Where-Object { $_ -like 'fpr:*' }) -split ':')[9]
    & $gpg @opts --output "$work/packmesh-signing-key.asc" --armor --export
    foreach ($asset in 'packmesh-agent.exe','packmesh-installer.exe','packmesh-poll.exe') {
        [IO.File]::WriteAllText("$work/$asset", $asset)
        & $gpg @opts --detach-sign "$work/$asset"
    }
    Confirm-Release $gpg $work $pin
    Reject { Confirm-Release $gpg $work ('A' * 40) }
    foreach ($asset in 'packmesh-agent.exe','packmesh-installer.exe','packmesh-poll.exe') {
        [IO.File]::WriteAllText("$work/$asset", 'altered')
        Reject { Confirm-Release $gpg $work $pin }
        [IO.File]::WriteAllText("$work/$asset", $asset)
    }
} finally {
    & gpgconf --homedir $work --kill gpg-agent
    Remove-Item -LiteralPath $work -Recurse -Force
}
