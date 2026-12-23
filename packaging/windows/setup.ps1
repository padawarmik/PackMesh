#Requires -Version 5.1
[CmdletBinding(DefaultParameterSetName='Pair')]
param(
    [Parameter(Mandatory)][string]$Server,
    [Parameter(Mandatory)][string]$Device,
    [Parameter(Mandatory, ParameterSetName='Install')][string]$UserSid,
    [Parameter(ParameterSetName='Install')][string[]]$Packages = @()
)
$ErrorActionPreference = 'Stop'

function Install-Release($Root, $Pin, $Version) {
    $asset = Join-Path $Root 'packmesh-agent-x64.msi'
    $hash = (Get-FileHash -LiteralPath $asset -Algorithm SHA256).Hash.ToLowerInvariant()
    $data = [Text.Encoding]::ASCII.GetBytes("${Version}:$hash")
    $signature = [IO.File]::ReadAllBytes("$asset.rsa")
    $parameters = New-Object Security.Cryptography.RSAParameters
    $parameters.Modulus = [byte[]]$(for ($i=0; $i -lt $Pin.Length; $i+=2) { [Convert]::ToByte($Pin.Substring($i,2),16) })
    $parameters.Exponent = [byte[]](1,0,1)
    $rsa = [Security.Cryptography.RSA]::Create()
    try {
        $rsa.ImportParameters($parameters)
        if (!$rsa.VerifyData($data, $signature, [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)) {
            throw 'Invalid Windows package signature.'
        }
    } finally { $rsa.Dispose() }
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
if (Test-Path -LiteralPath $root) { throw 'Existing installation: refusing to overwrite.' }
$null = New-Item -ItemType Directory -Path $root
$acl = Get-Acl -LiteralPath $root
$acl.SetSecurityDescriptorSddlForm('O:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)')
Set-Acl -LiteralPath $root -AclObject $acl
# Download only under the protected directory, never in the user's TEMP.
$stage = Join-Path $root ([guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $stage
try {
    $pin = '95BF65EDF1A64CDA46581917E9DC04F494D77B50EA8B8841BEE827D217260760EA61A39917AA04FE2D320CBA77B41B53E9D8B75E3E9C6F7A12093CD6987B43DE5963CE6DE60A0179190439480D8F21B27E67DF3277236AF3A165CB0D5B6F6841174F8030F5101A9847685799D47E4C7E5A758C931321405D103A8F6FC7801692F911AB7CC266FE8A8110593F8CBCEF6470BA3849695973DC8DE2A7CAD631166585533CD653D74B0D20B461E01E69C7260504F3CDB35B7C895356325E06BD8E477001D34BCCFEDD776F7D1908507D9DFAE25DBF697364C1A274664EA16634394EF0D3AFBA2D759EFA69F6FE2E2C2405F89D4DFFB413E250F20DCC011EEB1397A583DE0A1CF3D786F5219DC17EA96BA7748FA3CF269505CC10E5E612869A7793660B9B141A8DAADF58594036DF8BBEB9416890C3371ED1A966585D49424AAABE3E71B25229E021DD7E86703119DF8B1816182F278A68AD028902CDC38A73F1699BCFB8CF39968F383EF9D3DE037C88B29B1A6AB5980DA88B69C06165C829A43C97'
    $version = 'v0.13.0'
    $base = "https://github.com/padawarmik/PackMesh/releases/download/$version"
    foreach ($file in 'packmesh-agent-x64.msi','packmesh-agent-x64.msi.rsa') {
        Invoke-WebRequest -UseBasicParsing -Uri "$base/$file" -OutFile "$stage\$file"
    }
    Install-Release $stage $pin $version
} finally { Remove-Item -LiteralPath $stage -Recurse -Force }
foreach ($file in 'packmesh-agent.exe','packmesh-installer.exe','packmesh-poll.exe','packmesh-gui.exe') {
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
