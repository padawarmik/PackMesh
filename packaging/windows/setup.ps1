#Requires -Version 5.1
[CmdletBinding(DefaultParameterSetName='Pair')]
param(
    [Parameter(Mandatory)][string]$Server,
    [Parameter(Mandatory)][string]$Device,
    [Parameter(Mandatory, ParameterSetName='Install')][string]$UserSid
)
$ErrorActionPreference = 'Stop'

# packmesh-installer.exe embeds the functions up to the marker below and runs them as SYSTEM.
function Get-Pin {
    $pin = '95BF65EDF1A64CDA46581917E9DC04F494D77B50EA8B8841BEE827D217260760EA61A39917AA04FE2D320CBA77B41B53E9D8B75E3E9C6F7A12093CD6987B43DE5963CE6DE60A0179190439480D8F21B27E67DF3277236AF3A165CB0D5B6F6841174F8030F5101A9847685799D47E4C7E5A758C931321405D103A8F6FC7801692F911AB7CC266FE8A8110593F8CBCEF6470BA3849695973DC8DE2A7CAD631166585533CD653D74B0D20B461E01E69C7260504F3CDB35B7C895356325E06BD8E477001D34BCCFEDD776F7D1908507D9DFAE25DBF697364C1A274664EA16634394EF0D3AFBA2D759EFA69F6FE2E2C2405F89D4DFFB413E250F20DCC011EEB1397A583DE0A1CF3D786F5219DC17EA96BA7748FA3CF269505CC10E5E612869A7793660B9B141A8DAADF58594036DF8BBEB9416890C3371ED1A966585D49424AAABE3E71B25229E021DD7E86703119DF8B1816182F278A68AD028902CDC38A73F1699BCFB8CF39968F383EF9D3DE037C88B29B1A6AB5980DA88B69C06165C829A43C97'
    $pin
}

function Confirm-Release($Root, $Pin, $Version) {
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
}

function Install-Release($Root, $Pin, $Version) {
    Confirm-Release $Root $Pin $Version
    $arguments = '/i "' + $Root + '\packmesh-agent-x64.msi" /qn /norestart'
    $deadline = (Get-Date).AddMinutes(10)
    while ($true) {
        $process = Start-Process -FilePath 'C:\Windows\System32\msiexec.exe' -ArgumentList $arguments -Wait -PassThru
        # 1618: another installation is running, for example from Windows Update.
        if ($process.ExitCode -ne 1618 -or (Get-Date) -gt $deadline) { break }
        Start-Sleep -Seconds 5
    }
    if ($process.ExitCode -ne 0) {
        throw "MSI returned $($process.ExitCode). Check installation and reboot requirements before configuring the service."
    }
}

function Get-Installed {
    # One by one: Windows PowerShell cannot read some values that other programs write there.
    Get-ChildItem 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall' | ForEach-Object {
        try { Get-ItemProperty -LiteralPath $_.PSPath -Name DisplayName, DisplayVersion -ErrorAction Stop } catch { $null = $_ }
    } | Where-Object { $_.DisplayName -ceq 'PackMesh Agent' }
}

# Stage only under the protected directory, never in a user's TEMP.
function Save-Release($Root, $Version) {
    $stage = "$Root\update"
    if (Test-Path -LiteralPath $stage) { throw 'Another PackMesh update is running.' }
    $releases = @{ $stage = $Version }
    # Without the installed release there is no way back, so do not start.
    $installed = Get-Installed
    if ($installed) { $releases["$stage\previous"] = "v$($installed.DisplayVersion)" }
    try {
        foreach ($release in $releases.GetEnumerator()) {
            $null = New-Item -ItemType Directory -Force -Path $release.Key
            $version = $release.Value
            foreach ($file in 'packmesh-agent-x64.msi','packmesh-agent-x64.msi.rsa') {
                Invoke-WebRequest -UseBasicParsing -TimeoutSec 300 -Uri "https://github.com/padawarmik/PackMesh/releases/download/$version/$file" -OutFile "$($release.Key)\$file"
            }
            Confirm-Release $release.Key (Get-Pin) $version
        }
    } catch {
        Remove-Item -LiteralPath $stage -Recurse -Force
        throw
    }
}

# Also runs when the service starts, in case a reboot interrupted an update.
function Resume-Polling($Root) {
    $stage = "$Root\update"
    if (Test-Path -LiteralPath "$stage\resume") { $null = Enable-ScheduledTask -TaskName PackMeshPoll }
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
}

function Get-Running($Root, $Name) {
    Get-Process -Name $Name -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$Root\*" }
}

# Open files would postpone the replacement until a reboot.
function Stop-Agent($Root, [switch]$Force) {
    $task = Get-ScheduledTask -TaskName PackMeshPoll -ErrorAction SilentlyContinue
    if ($task -and "$($task.State)" -ne 'Disabled') {
        $null = New-Item -ItemType File -Path "$Root\update\resume"
        $null = Disable-ScheduledTask -TaskName PackMeshPoll
    }
    # The sync that requested this update still has to send its report.
    $deadline = (Get-Date).AddMinutes(10)
    while (Get-Running $Root 'packmesh-agent','packmesh-poll') {
        if ((Get-Date) -gt $deadline) {
            # A version that does not work may never end.
            if ($Force) { break }
            throw 'PackMesh is still running.'
        }
        Start-Sleep -Seconds 1
    }
    $deadline = (Get-Date).AddMinutes(1)
    Stop-Service -Name PackMeshInstaller
    Get-Running $Root 'packmesh-*' | Stop-Process -Force -ErrorAction SilentlyContinue
    while (Get-Running $Root 'packmesh-*') {
        if ((Get-Date) -gt $deadline) { throw 'PackMesh is still running.' }
        Start-Sleep -Milliseconds 200
    }
}

# Runs a program as the user of the task. Returns its exit code, or nothing while the user is signed out.
function Invoke-AsTaskUser($Task, $Execute, $Argument) {
    $name = 'PackMeshCheck'
    $action = New-ScheduledTaskAction -Execute $Execute -Argument $Argument
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    $null = Register-ScheduledTask -TaskName $name -Action $action -Principal $Task.Principal -Settings $settings -Force
    try {
        Start-ScheduledTask -TaskName $name
        $started = Get-Date
        do {
            Start-Sleep -Seconds 1
            $age = ((Get-Date) - $started).TotalSeconds
            $result = [uint32](Get-ScheduledTaskInfo -TaskName $name).LastTaskResult
            # 0x41303: not run yet. 0x41301: running.
        } while (($result -eq 0x41303 -and $age -lt 30) -or ($result -eq 0x41301 -and $age -lt 300))
        # 2147946720 (0x800710E0): refused, because the user is signed out.
        if ($result -ne 0x41303 -and $result -ne 2147946720) { $result }
    } finally { Unregister-ScheduledTask -TaskName $name -Confirm:$false }
}

# Returns what is wrong with the installed version, or nothing. This script still belongs to the previous one.
function Get-AgentProblem($Root, $Version, [switch]$Check) {
    # Not Start-Process: in Windows PowerShell it can lose the exit code of a short process.
    $start = New-Object Diagnostics.ProcessStartInfo "$Root\packmesh-agent.exe", '--version'
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    try {
        $process = [Diagnostics.Process]::Start($start)
        if (!$process.WaitForExit(60000)) {
            $process.Kill()
            return 'The agent does not start: no answer within a minute'
        }
        $output = $process.StandardOutput.ReadToEnd().Trim()
    } catch { return "The agent does not start: $_" }
    if ($process.ExitCode -ne 0 -or $output -notlike "*$($Version.TrimStart('v'))") {
        return "The agent does not start: exit code $($process.ExitCode), version '$output'"
    }
    Start-Sleep -Seconds 5
    $service = (Get-Service -Name PackMeshInstaller).Status
    if ($service -ne 'Running') { return "The service does not run: $service" }
    $task = Get-ScheduledTask -TaskName PackMeshPoll -ErrorAction SilentlyContinue
    if (!$Check -or !$task) { return }
    foreach ($pause in 20, 40, 0) {
        # An error of the Task Scheduler says nothing about the agent.
        try { $code = Invoke-AsTaskUser $task "$Root\packmesh-poll.exe" "check $($task.Actions[0].Arguments)" } catch {
            Write-Warning "The connection was not tested: $_"
            return
        }
        if (!$code) { return }
        # The server may just be restarting.
        Start-Sleep -Seconds $pause
    }
    "The agent cannot fetch its plan or read the packages: exit code $code"
}

# Replaces an existing installation with the staged release. Policy, pairing and task stay.
# If the new version does not work, installs the previous one again. -Check includes the server.
function Update-Release($Root, $Pin, $Version, [switch]$Check) {
    $stage = "$Root\update"
    $previous = "$Root\previous"
    $marker = "$Root\update-failed"
    $number = $Version.TrimStart('v')
    $from = "v$((Get-Installed).DisplayVersion)"
    $failure = $null
    $problem = $null
    try {
        Stop-Agent $Root
        # Resume-Polling deletes the staging directory.
        if (Test-Path -LiteralPath $previous) { Remove-Item -LiteralPath $previous -Recurse -Force }
        Move-Item -LiteralPath "$stage\previous" -Destination $previous
        # The agent reads this and does not retry the version for a day.
        Set-Content -LiteralPath $marker -Value $number -Encoding ASCII
        try { Install-Release $stage $Pin $Version } catch {
            Set-Content -LiteralPath $marker -Value $number, "$_" -Encoding ASCII
            throw
        }
    } catch { $failure = $_ }
    try { Resume-Polling $Root } finally {
        try { Start-Service -Name PackMeshInstaller } catch { $problem = "The service does not start: $_" }
    }
    if ($failure) {
        # Usually Windows Installer has rolled back. Otherwise files are replaced, so restore them.
        if ("v$((Get-Installed).DisplayVersion)" -eq $from) { throw $failure }
        $problem = "$failure"
    }
    if (!$problem) { $problem = Get-AgentProblem $Root $Version -Check:$Check }
    if ($problem) {
        Set-Content -LiteralPath $marker -Value $number, $problem -Encoding ASCII
        $null = New-Item -ItemType Directory -Path $stage
        try {
            Stop-Agent $Root -Force
            Install-Release $previous $Pin $from
        } finally {
            try { Resume-Polling $Root } finally { Start-Service -Name PackMeshInstaller }
        }
        Remove-Item -LiteralPath $previous -Recurse -Force
        throw "PackMesh $from was restored. $problem"
    }
    Remove-Item -LiteralPath $marker
    Remove-Item -LiteralPath $previous -Recurse -Force
}
# End of shared functions.

function Confirm-Existing($Root, $Sid, $Arguments) {
    if (!(Get-Installed) -or !(Get-Service -Name PackMeshInstaller -ErrorAction SilentlyContinue)) {
        throw 'Incomplete or pre-MSI installation: see packaging/windows/README.md.'
    }
    $policy = Get-Content -LiteralPath "$Root\policy.json" -Raw | ConvertFrom-Json
    if ($policy.sid -cne $Sid) { throw 'PackMesh is installed for another user.' }
    $task = Get-ScheduledTask -TaskName PackMeshPoll
    if ($task.Actions[0].Arguments -cne $Arguments) { throw 'PackMesh is installed for another server or device.' }
}

function New-Policy([string]$Sid) {
    if ($Sid -cnotmatch '\AS-1-5-21-(?:[0-9]+-){3}[0-9]+\z') { throw 'Expected a local or domain user SID.' }
    ConvertTo-Json -Compress -InputObject @{sid=$Sid; packages=@()}
}

function Get-Version {
    $version = 'v0.26.1'
    $version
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
$policy = New-Policy $UserSid
if (Test-Path -LiteralPath $root) {
    Confirm-Existing $root $UserSid "$Server $Device"
    Save-Release $root (Get-Version)
    Update-Release $root (Get-Pin) (Get-Version)
    Write-Host 'PackMesh updated. Policy and scheduled task are unchanged.'
    return
}
$null = New-Item -ItemType Directory -Path $root
$acl = Get-Acl -LiteralPath $root
$acl.SetSecurityDescriptorSddlForm('O:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)')
Set-Acl -LiteralPath $root -AclObject $acl
Save-Release $root (Get-Version)
try { Install-Release "$root\update" (Get-Pin) (Get-Version) }
finally { Remove-Item -LiteralPath "$root\update" -Recurse -Force }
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
