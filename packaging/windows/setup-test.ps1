# Portable contract tests: run with pwsh -NoProfile -File packaging/windows/setup-test.ps1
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
# Real detached signatures, ephemeral keys and local fixtures only.
$work = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
# Windows PowerShell exposes a read-only KeySize on the default RSA provider.
$key = [Security.Cryptography.RSACryptoServiceProvider]::new(3072)
try {
    Check ($key.KeySize -eq 3072) 'Expected a 3072-bit fixture key'
    $null = New-Item -ItemType Directory -Path $work
    $pin = [BitConverter]::ToString($key.ExportParameters($false).Modulus).Replace('-', '')
    $asset = 'packmesh-agent-x64.msi'
    [IO.File]::WriteAllText("$work/$asset", $asset)
    $hash = (Get-FileHash "$work/$asset").Hash.ToLowerInvariant()
    $data = [Text.Encoding]::ASCII.GetBytes("v1:$hash")
    $signature = $key.SignData($data, [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
    [IO.File]::WriteAllBytes("$work/$asset.rsa", $signature)
    # Intercept the only machine operation; never launch msiexec.
    $script:calls = 0
    $script:result = 0
    function Start-Process($FilePath, $ArgumentList, [switch]$Wait, [switch]$PassThru) {
        $script:calls++
        Check ($FilePath -ceq 'C:\Windows\System32\msiexec.exe' -and $Wait -and $PassThru) 'Unsafe MSI launch'
        Check ($ArgumentList -ceq ('/i "' + $work + '\packmesh-agent-x64.msi" /qn /norestart')) 'Wrong arguments'
        [pscustomobject]@{ ExitCode = $script:result }
    }
    Install-Release $work $pin 'v1'
    Check ($script:calls -eq 1) 'Verified MSI not installed'
    Reject { Install-Release $work $pin 'v2' }
    $script:result = 1603
    Reject { Install-Release $work $pin 'v1' }
    $script:result = 0
    Reject { Install-Release $work ('A' * 768) 'v1' }
    [IO.File]::WriteAllText("$work/$asset", 'altered')
    Reject { Install-Release $work $pin 'v1' }
    Remove-Item -LiteralPath "$work/$asset.rsa"
    Reject { Install-Release $work $pin 'v1' }
    Check ($script:calls -eq 2) 'Unverified MSI reached msiexec'
    Check ((Get-Pin).Length -eq 768 -and (Get-Version) -cmatch '\Av\d+\.\d+\.\d+\z') 'Release constants'
    # An update in progress must not be overwritten.
    $null = New-Item -ItemType Directory -Path "$work\update"
    function Invoke-WebRequest { throw 'Unexpected download' }
    try { Save-Release $work 'v1'; throw 'accepted' } catch { Check ("$_" -match 'Another PackMesh update') "$_" }
} finally {
    $key.Dispose()
    Remove-Item -LiteralPath $work -Recurse -Force
}
