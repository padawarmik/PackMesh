#Requires -Version 5.1
[CmdletBinding(DefaultParameterSetName='Pair')]
param(
    [Parameter(Mandatory)][string]$Server,
    [Parameter(Mandatory)][string]$Device,
    [Parameter(Mandatory, ParameterSetName='Install')][string]$UserSid,
    [Parameter(ParameterSetName='Install')][string[]]$Packages = @()
)
$ErrorActionPreference = 'Stop'

function Confirm-Release($Gpg, $Root, $Pin) {
    $homeDir = Join-Path $Root ([guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $homeDir
    $opts = @('--no-options','--homedir',$homeDir,'--batch','--no-autostart')
    try {
        & $Gpg @opts --import "$Root/packmesh-signing-key.asc"
        if ($LASTEXITCODE) { throw 'Signing key import failed.' }
        $asset = 'packmesh-agent-x64.msi'
        $lines = & $Gpg @opts --status-fd 1 --verify "$Root/$asset.sig" "$Root/$asset"
        if ($LASTEXITCODE -or !($lines -cmatch ('^\[GNUPG:\] VALIDSIG ' + [regex]::Escape($Pin) + ' '))) {
            throw "Invalid signature for $asset"
        }
    } finally { Remove-Item -LiteralPath $homeDir -Recurse -Force }
}

function Install-Release($Gpg, $Root, $Pin) {
    Confirm-Release $Gpg $Root $Pin
    $arguments = '/i "' + $Root + '\packmesh-agent-x64.msi" /qn /norestart'
    $process = Start-Process -FilePath 'C:\Windows\System32\msiexec.exe' -ArgumentList $arguments -Wait -PassThru
    if ($process.ExitCode -ne 0) {
        throw "MSI returned $($process.ExitCode). Check installation and reboot requirements before configuring the service."
    }
}

function New-Policy([string]$Sid, [string[]]$Packages) {
    if ($Sid -cnotmatch '\AS-1-5-21-(?:[0-9]+-){3}[0-9]+\z') { throw 'Expected a local or domain user SID.' }
    foreach ($package in $Packages) {
        if ($package -cnotmatch '\A(winget|choco):([a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9][a-zA-Z0-9_-]*)*)\z') {
            throw 'Invalid package target.'
        }
        $source = $Matches[1]
        $id = $Matches[2]
        if (($source -eq 'winget' -and (!$id.Contains('.') -or $id.Length -gt 255)) -or
            ($source -eq 'choco' -and ($id -eq 'all' -or $id.Length -gt 100))) { throw 'Invalid package ID.' }
    }
    ConvertTo-Json -Compress -InputObject @{sid=$Sid; packages=@($Packages)}
}

function Check-Target([string]$Server, [string]$Device) {
    if ($Server -cnotmatch '\Ahttps://[a-zA-Z0-9.-]+(:[0-9]{1,5})?\z' -or
        ([uri]$Server).Authority -ne $Server.Substring(8) -or
        $Device -cnotmatch '\A[a-zA-Z0-9_-]{1,64}\z') { throw 'Expected an HTTPS origin and device ID.' }
}

Check-Target $Server $Device
if ($env:OS -ne 'Windows_NT' -or ![Environment]::Is64BitProcess) { throw 'Use x64 Windows PowerShell.' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = [Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$root = 'C:\Program Files\PackMesh'
$agent = "$root\packmesh-agent.exe"
if ($PSCmdlet.ParameterSetName -eq 'Pair') {
    if ($admin) { throw 'Pair in a non-elevated terminal.' }
    & $agent provision $Server $Device
    if ($LASTEXITCODE) { throw 'Provisioning failed. Check pairing before retrying.' }
    return
}
if (!$admin) { throw 'Open an administrator terminal for initial machine setup.' }
$policy = New-Policy $UserSid $Packages
$gpg = @('C:\Program Files\GnuPG\bin\gpg.exe','C:\Program Files (x86)\GnuPG\bin\gpg.exe') |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (!$gpg) { throw 'Install machine-wide GnuPG first.' }
if (Test-Path -LiteralPath $root) { throw 'Existing installation: refusing to overwrite.' }
$null = New-Item -ItemType Directory -Path $root
$acl = Get-Acl -LiteralPath $root
$acl.SetSecurityDescriptorSddlForm('O:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)')
Set-Acl -LiteralPath $root -AclObject $acl
# Download only under the protected directory, never in the user's TEMP.
$stage = Join-Path $root ([guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $stage
try {
    $base = 'https://github.com/padawarmik/PackMesh/releases/download/v0.10.1'
    foreach ($file in 'packmesh-signing-key.asc','packmesh-agent-x64.msi','packmesh-agent-x64.msi.sig') {
        Invoke-WebRequest -UseBasicParsing -Uri "$base/$file" -OutFile "$stage\$file"
    }
    Install-Release $gpg $stage '1153E6C17239FDBD4D37627FF00879426E21ADC1'
} finally { Remove-Item -LiteralPath $stage -Recurse -Force }
foreach ($file in 'packmesh-agent.exe','packmesh-installer.exe','packmesh-poll.exe') {
    if (!(Test-Path -LiteralPath "$root\$file" -PathType Leaf)) { throw "MSI did not install $file" }
}
Set-Content -LiteralPath "$root\policy.json" -Value $policy -Encoding UTF8
& 'C:\Windows\System32\icacls.exe' "$root\*" /setowner '*S-1-5-32-544'
if ($LASTEXITCODE) { throw 'Cannot secure installed files.' }
$acl.SetSecurityDescriptorSddlForm('O:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;FRFX;;;BU)')
Set-Acl -LiteralPath $root -AclObject $acl
$null = New-Service -Name PackMeshInstaller -BinaryPathName ('"' + $root + '\packmesh-installer.exe"') -StartupType Automatic
Start-Service PackMeshInstaller
$principal = New-ScheduledTaskPrincipal -UserId $UserSid -LogonType Interactive -RunLevel Limited
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$action = New-ScheduledTaskAction -Execute "$root\packmesh-poll.exe" -Argument "$Server $Device" -WorkingDirectory $root
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName PackMeshPoll -Principal $principal -Trigger $trigger -Action $action -Settings $settings
Write-Host 'Machine setup complete. Pair now as the selected user.'
