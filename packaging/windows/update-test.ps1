# Upgrades a real installation. Disposable administrator machines only (CI).
param([Parameter(Mandatory)][string]$Old, [Parameter(Mandatory)][string]$New)
$ErrorActionPreference = 'Stop'
if (!$env:CI) { throw 'This test installs a service. Run it only on a disposable machine.' }
function Check($condition, $message) { if (!$condition) { throw $message } }
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'setup.ps1'), [ref]$null, [ref]$null)
foreach ($node in $ast.EndBlock.Statements) {
    if ($node -is [System.Management.Automation.Language.FunctionDefinitionAst]) { . ([scriptblock]::Create($node.Extent.Text)) }
}
$root = 'C:\Program Files\PackMesh'
Check (!(Test-Path -LiteralPath $root)) 'PackMesh is already installed'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$target = 'https://127.0.0.1:9 ci'
$key = [Security.Cryptography.RSACryptoServiceProvider]::new(3072)
$pin = [BitConverter]::ToString($key.ExportParameters($false).Modulus).Replace('-', '')

function Stage($Msi, $Version, $Directory = "$root\update") {
    $null = New-Item -ItemType Directory -Path $Directory
    Copy-Item -LiteralPath $Msi -Destination "$Directory\packmesh-agent-x64.msi"
    $hash = (Get-FileHash -LiteralPath $Msi).Hash.ToLowerInvariant()
    $signature = $key.SignData([Text.Encoding]::ASCII.GetBytes("${Version}:$hash"), [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
    [IO.File]::WriteAllBytes("$Directory\packmesh-agent-x64.msi.rsa", $signature)
}
function Hashes { (Get-ChildItem "$root\*.exe" | Sort-Object Name | ForEach-Object { (Get-FileHash $_).Hash }) -join ',' }
function Check-Running($Case) {
    Check ((Get-Service PackMeshInstaller).Status -eq 'Running') "${Case}: service is not running"
    Check ("$((Get-ScheduledTask PackMeshPoll).State)" -ne 'Disabled') "${Case}: polling stayed disabled"
    Check (!(Test-Path "$root\update")) "${Case}: staging directory left behind"
    Check (!(Get-ScheduledTask PackMeshCheck -ErrorAction SilentlyContinue)) "${Case}: check task left behind"
    Check ((Get-FileHash "$root\policy.json").Hash -eq $policy) "${Case}: policy changed"
}

# Same layout, permissions and service as setup.ps1, but with a local older MSI.
$null = New-Item -ItemType Directory -Path $root
$acl = Get-Acl -LiteralPath $root
$acl.SetSecurityDescriptorSddlForm('O:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;FRFX;;;BU)')
Set-Acl -LiteralPath $root -AclObject $acl
Stage $Old 'v0.0.1'
Install-Release "$root\update" $pin 'v0.0.1'
Remove-Item "$root\update" -Recurse -Force
Set-Content "$root\policy.json" (New-Policy $sid) -Encoding UTF8
& 'C:\Windows\System32\icacls.exe' "$root\*" /setowner '*S-1-5-32-544'
$policy = (Get-FileHash "$root\policy.json").Hash
$null = New-Service -Name PackMeshInstaller -BinaryPathName ('"' + $root + '\packmesh-installer.exe"') -StartupType Automatic
Start-Service PackMeshInstaller
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$action = New-ScheduledTaskAction -Execute "$root\packmesh-poll.exe" -Argument $target -WorkingDirectory $root
$null = Register-ScheduledTask -TaskName PackMeshPoll -Trigger $trigger -Action $action -Principal (New-ScheduledTaskPrincipal -UserId $sid -LogonType Interactive -RunLevel Limited)
$before = Hashes

Confirm-Existing $root $sid $target
foreach ($bad in @('S-1-5-21-1-2-3-4', $target), @($sid, 'https://other.example ci')) {
    $rejected = $false
    try { Confirm-Existing $root $bad[0] $bad[1] } catch { $rejected = $true }
    Check $rejected 'Accepted an installation for another user or server'
}
Write-Host 'PASS existing installation checks'

# A real task of this user, so the exit code comes from the Task Scheduler.
$poll = Get-ScheduledTask PackMeshPoll
foreach ($expected in 0, 7) {
    $code = Invoke-AsTaskUser $poll 'C:\Windows\System32\cmd.exe' "/c exit $expected"
    Check ($code -eq $expected) "Expected exit code $expected from the task, got '$code'"
}
Write-Host 'PASS check as the user'

# The new MSI installs, but the version does not work: another number first, then no server.
foreach ($case in @('v0.26.1', $false, 'does not start'), @('v0.26.0', $true, 'cannot fetch its plan')) {
    $version, $server, $reason = $case
    Stage $New $version
    Stage $Old 'v0.0.1' "$root\update\previous"
    $message = ''
    try { Update-Release $root $pin $version -Check:$server } catch { $message = "$_" }
    Write-Host "${version}: $message"
    Check ($message -match '^PackMesh v0\.0\.1 was restored' -and $message -match $reason) 'A version that does not work was kept'
    Check-Running "restore after $version"
    Check ((Hashes) -eq $before) 'The previous binaries were not restored'
    Check (@(Get-Installed).Count -eq 1 -and (Get-Installed).DisplayVersion -eq '0.0.1') 'Windows lists another version'
    $failed = @(Get-Content "$root\update-failed")
    Check ($failed[0] -ceq $version.TrimStart('v') -and $failed[1] -match $reason) "The reason was not recorded: $failed"
    Check (!(Test-Path "$root\previous")) 'The previous MSI was left behind'
}
Write-Host 'PASS restore'

Stage $New 'v0.26.0'
Stage $Old 'v0.0.1' "$root\update\previous"
Update-Release $root $pin 'v0.26.0'
Check-Running 'upgrade'
Check (!(Test-Path "$root\previous")) 'The previous MSI was left behind after the upgrade'
$after = Hashes
Check ($after -ne $before) 'Binaries were not replaced'
Check (!(Test-Path "$root\update-failed")) 'Successful update marked as failed'
Check ((& "$root\packmesh-agent.exe" --version) -match '\d+\.\d+\.\d+') 'Updated agent does not start'
$run = (Get-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run').PackMesh
Check ($run -ceq "`"$root\packmesh-gui.exe`" --tray-auto") "Unexpected tray autostart: $run"
Write-Host 'PASS upgrade'

$broken = Join-Path $env:RUNNER_TEMP 'broken.msi'
Set-Content $broken 'not an installer'
Stage $broken 'v9999.0.0'
Stage $New 'v0.26.0' "$root\update\previous"
$rejected = $false
try { Update-Release $root $pin 'v9999.0.0' } catch { $rejected = $true }
Check $rejected 'Broken MSI accepted'
Check-Running 'failed update'
Check ((Hashes) -eq $after) 'Failed update changed binaries'
$failed = @(Get-Content "$root\update-failed")
Check ($failed[0] -ceq '9999.0.0' -and $failed[1] -match 'MSI returned') "Failed version not recorded: $failed"
Write-Host 'PASS failed update'

# Interrupted update: the service itself, running as SYSTEM, restores polling.
Stop-Service PackMeshInstaller
$null = New-Item -ItemType Directory "$root\update"
$null = New-Item -ItemType File "$root\update\resume"
$null = Disable-ScheduledTask PackMeshPoll
Start-Service PackMeshInstaller
$deadline = (Get-Date).AddMinutes(2)
while ((Test-Path "$root\update") -and (Get-Date) -lt $deadline) { Start-Sleep 1 }
Check-Running 'interrupted update'
Write-Host 'PASS interrupted update'

# Installs need no local permission. The service runs as SYSTEM, like on a real computer.
function Request-Install($Package, $Delay = 0) {
    # .NET asks for more than the pipe grants unless the exact rights are given.
    $rights = [IO.Pipes.PipeAccessRights]0x12008b
    $pipe = [IO.Pipes.NamedPipeClientStream]::new('.', 'PackMeshInstaller', $rights, 'None', 'Identification', 'None')
    try {
        $pipe.Connect(10000)
        Start-Sleep -Milliseconds $Delay
        $line = [Text.Encoding]::ASCII.GetBytes("$Package`n")
        $pipe.Write($line, 0, $line.Length)
        $reader = [IO.StreamReader]::new($pipe)
        $reader.ReadLine()
        # After an error comes the reason, up to a zero byte.
        $script:Reason = ''
        while (($char = $reader.Read()) -gt 0) { $script:Reason += [char]$char }
    } finally { $pipe.Dispose() }
}
# The service hides WinGet's output, so repeat the call as SYSTEM and show everything.
function Show-WinGetLog {
    Write-Host "answer: '$result'"
    Get-Content "$root\installer.log" -ErrorAction Continue | Out-Host
    if (Test-Path C:\ProgramData\chocolatey) { & icacls.exe C:\ProgramData\chocolatey 'C:\ProgramData\chocolatey\*' | Out-Host }
    $script = {
        "TEMP=$env:TEMP"
        $apps = Get-ChildItem 'C:\Program Files\WindowsApps' -Directory | Where-Object Name -Match 'DesktopAppInstaller|VCLibs|WindowsAppRuntime'
        $apps | ForEach-Object { "$($_.CreationTime.ToString('s')) $($_.Name) winget.exe=$(Test-Path "$($_.FullName)\winget.exe")" }
        Get-AppxPackage -AllUsers Microsoft.DesktopAppInstaller | ForEach-Object { "registered $($_.PackageFullName) $($_.Status)" }
        $libraries = $apps | Where-Object Name -Match '^Microsoft\.VCLibs\.140\.00(\.UWPDesktop)?_.*_x64__' | ForEach-Object FullName
        $env:Path = (@($env:Path) + $libraries) -join ';'
        foreach ($app in $apps | Where-Object Name -Match '^Microsoft\.DesktopAppInstaller_.*_x64__') {
            "=== $($app.Name)"
            & "$($app.FullName)\winget.exe" --version 2>&1
            "version exit 0x$('{0:X8}' -f $LASTEXITCODE)"
            & "$($app.FullName)\winget.exe" install --id WinDirStat.WinDirStat --exact --source winget --scope machine --silent --disable-interactivity --accept-package-agreements --accept-source-agreements --verbose-logs 2>&1
            "install exit 0x$('{0:X8}' -f $LASTEXITCODE)"
        }
    }
    $out = 'C:\Windows\Temp\packmesh-winget.txt'
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes("& { $script } *> $out"))
    $action = New-ScheduledTaskAction -Execute powershell.exe -Argument "-NoProfile -EncodedCommand $encoded"
    Register-ScheduledTask PackMeshDiagnosis -Action $action -User SYSTEM -RunLevel Highest -Force | Out-Null
    Start-ScheduledTask PackMeshDiagnosis
    for ($i = 0; $i -lt 90; $i++) {
        Start-Sleep 1
        if ((Get-ScheduledTask PackMeshDiagnosis).State -ne 'Running') { break }
    }
    Get-Content $out -ErrorAction Continue | Out-Host
    Get-ChildItem "$root\temp", C:\Windows\Temp, C:\Windows\SystemTemp, C:\Windows\System32\config\systemprofile\AppData\Local -Recurse -File -Filter 'WinGet*.log' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime | Select-Object -Last 4 |
        ForEach-Object { Write-Host "--- $($_.FullName)"; Get-Content $_.FullName -Tail 60 | Out-Host }
}
function Installed($Name) {
    Get-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*' |
        Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -like "$Name*" }
}
Check (!(Installed 'WinDirStat')) 'The test package is already installed'
# The service must wait for a request that arrives some time after the connection.
Check ((Request-Install 'choco:--invalid' 500) -ceq 'ERROR') 'Invalid package accepted'
Check (!(Select-String -LiteralPath "$root\installer.log" -SimpleMatch 'closed the connection')) 'A request was refused before it arrived'
Write-Host 'PASS delayed request'
$started = Get-Date
$result = Request-Install 'winget:WinDirStat.WinDirStat'
if ($result -cne 'OK') { Show-WinGetLog }
Check ($result -ceq 'OK') 'WinGet installation failed'
Check (Installed 'WinDirStat') 'WinGet reported success without installing'
Write-Host 'PASS WinGet installation'

$choco = 'C:\ProgramData\chocolatey'
if (Test-Path $choco) { Move-Item $choco "$choco-before" }
# Any user could have created this directory, so its content must never run as SYSTEM.
New-Item -ItemType Directory "$choco\helpers" | Out-Null
Check ((Request-Install 'choco:jq') -ceq 'ERROR') 'A writable Chocolatey directory was trusted'
Check (!(Test-Path "$choco\bin")) 'Chocolatey was installed into a writable directory'
Remove-Item $choco -Recurse
Write-Host 'PASS writable Chocolatey directory'

$result = Request-Install 'choco:jq'
if ($result -cne 'OK') { Show-WinGetLog }
Check ($result -ceq 'OK') 'Chocolatey installation failed'
Check (Test-Path "$choco\lib\jq") 'Chocolatey reported success without installing'
Write-Host 'PASS Chocolatey installation, including Chocolatey itself'

# Chocolatey has written log files by now, and users may append to them.
Remove-Item "$choco\bin\choco.exe"
$result = Request-Install 'choco:jq'
if ($result -cne 'OK') { Show-WinGetLog }
Check ($result -ceq 'OK') 'Chocolatey was not repaired'
Write-Host 'PASS Chocolatey repair'
$shared = @(Get-ChildItem C:\Windows\Temp\WinGet, C:\Windows\Temp\chocolatey -Recurse -File -ErrorAction SilentlyContinue | Where-Object LastWriteTime -GT $started)
Check ($shared.Count -eq 0) "Installers used the shared temporary directory: $($shared.FullName)"
Check (Test-Path "$root\temp\WinGet") 'WinGet did not use the protected temporary directory'
Write-Host 'PASS protected temporary directory'
Check ((Request-Install 'winget:PackMesh.DoesNotExist') -ceq 'ERROR') 'A missing package was reported as installed'
Write-Host "Reason: $Reason"
Check ($Reason -match '^exit code 0x[0-9A-F]{8}\r?\n.*\w') 'The reason has no WinGet output'
Check ((Request-Install 'choco:packmesh-does-not-exist') -ceq 'ERROR') 'A missing Chocolatey package was reported as installed'
Write-Host "Reason: $Reason"
Check ($Reason -match 'packmesh-does-not-exist') 'The reason has no Chocolatey output'
Write-Host 'PASS failure reasons'

# Scheduled upgrades: start from an older version of the same packages.
function Version-Of($Name) { [version](Installed $Name | Select-Object -First 1).DisplayVersion }
Get-Process WinDirStat* -ErrorAction SilentlyContinue | Stop-Process -Force
& winget.exe uninstall --id WinDirStat.WinDirStat --exact --silent --disable-interactivity --accept-source-agreements | Out-Host
& winget.exe install --id WinDirStat.WinDirStat --version 2.2.2 --exact --source winget --scope machine --silent --disable-interactivity --accept-package-agreements --accept-source-agreements | Out-Host
$old = Version-Of 'WinDirStat'
$result = Request-Install 'upgrade winget:WinDirStat.WinDirStat'
Write-Host "WinDirStat $old -> $(Version-Of 'WinDirStat'): $result $Reason"
if ($result -cne 'OK') { Show-WinGetLog }
Check ($result -ceq 'OK' -and (Version-Of 'WinDirStat') -gt $old) 'WinGet did not upgrade the package'
# The agent recognizes these two codes and does not report them as failures.
Check ((Request-Install 'upgrade winget:WinDirStat.WinDirStat') -ceq 'ERROR' -and $Reason -match '^exit code 0x8A15002B') "A current package has an unexpected answer: $Reason"
Check ((Request-Install 'upgrade winget:PackMesh.DoesNotExist') -ceq 'ERROR' -and $Reason -match '^exit code 0x8A150014') "A missing package has an unexpected answer: $Reason"
Write-Host 'PASS WinGet upgrade'

& "$choco\bin\choco.exe" uninstall jq --yes --no-progress | Out-Host
& "$choco\bin\choco.exe" install jq --version=1.7.1 --yes --no-progress | Out-Host
Check ((& "$choco\bin\choco.exe" list jq --exact --limit-output) -match '^jq\|1\.7\.1$') 'The older Chocolatey package is missing'
$outdated = @(& "$choco\bin\choco.exe" outdated --limit-output --no-color --ignore-unfound)
Write-Host "outdated: $($outdated -join ' ') exit $LASTEXITCODE"
Check ($outdated -match '^jq\|1\.7\.1\|[0-9.]+\|false$') 'Chocolatey lists updates in another format'
$result = Request-Install 'upgrade choco:jq'
Check ($result -ceq 'OK') "Chocolatey upgrade failed: $Reason"
Check ((& "$choco\bin\choco.exe" list jq --exact --limit-output) -notmatch '\|1\.7\.1$') 'Chocolatey did not upgrade the package'
Check ((Request-Install 'upgrade choco:packmesh-does-not-exist') -ceq 'ERROR') 'An upgrade installed or accepted a missing package'
Write-Host 'PASS Chocolatey upgrade'

# Removals need no entry in policy.json, but the exact installed version.
Get-Process WinDirStat* -ErrorAction SilentlyContinue | Stop-Process -Force
Check ((Request-Install 'remove winget:WinDirStat.WinDirStat 0.0.1') -ceq 'ERROR') 'WinGet removed another version'
Check (Installed 'WinDirStat') 'A refused removal uninstalled the package'
$current = (Installed 'WinDirStat' | Select-Object -First 1).DisplayVersion
$result = Request-Install "remove winget:WinDirStat.WinDirStat $current"
Write-Host "remove WinDirStat ${current}: $result $Reason"
if ($result -cne 'OK') { Show-WinGetLog }
Check ($result -ceq 'OK' -and !(Installed 'WinDirStat')) 'WinGet did not uninstall the package'
Write-Host 'PASS WinGet removal'
$current = ((& "$choco\bin\choco.exe" list jq --exact --limit-output) -split '\|')[1]
$result = Request-Install "remove choco:jq $current"
Check ($result -ceq 'OK' -and !(Test-Path "$choco\lib\jq")) "Chocolatey removal failed: $Reason"
Check ((Request-Install 'remove choco:chocolatey 2.8.0') -ceq 'ERROR' -and (Test-Path "$choco\bin\choco.exe")) 'Chocolatey removed itself'
Write-Host 'PASS Chocolatey removal'
