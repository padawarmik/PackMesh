# Checks who can reach the SYSTEM service and its files, from real accounts.
# Needs the installation left by update-test.ps1. Disposable machines only (CI).
param([switch]$Probe, [string]$Request)
$ErrorActionPreference = 'Stop'
$root = 'C:\Program Files\PackMesh'
$service = 'PackMeshInstaller'

function Open-Pipe($Server, $Pipe) {
    # The exact rights that the service grants to the paired account.
    $client = [IO.Pipes.NamedPipeClientStream]::new($Server, $Pipe, [IO.Pipes.PipeAccessRights]0x12008b, 'None', 'Identification', 'None')
    try { $client.Connect(10000); $client } catch { $client.Dispose(); throw }
}
function Send-Request($Line) {
    $client = Open-Pipe '.' $service
    try {
        $bytes = [Text.Encoding]::ASCII.GetBytes($Line)
        $client.Write($bytes, 0, $bytes.Length)
        $reader = [IO.StreamReader]::new($client)
        $answer = $reader.ReadLine()
        while (($char = $reader.Read()) -gt 0) { $answer += if ($char -lt 32) { ' ' } else { [char]$char } }
        $answer
    } finally { $client.Dispose() }
}
# Prints one name=result line. Only Windows error 5 counts as a denial.
function Attempt($Name, $Action) {
    $result = try { & $Action } catch {
        $e = $_.Exception
        while ($e.InnerException) { $e = $e.InnerException }
        if (($e.HResult -band 0xffff) -eq 5) { 'denied' } else { "failed: $($e.GetType().Name) $($e.Message)" }
    }
    "$Name=$result"
}
function Test-Service {
    & 'C:\Windows\System32\sc.exe' $args | Out-Null
    if ($LASTEXITCODE -eq 5) { 'denied' } elseif ($LASTEXITCODE) { "failed: $LASTEXITCODE" } else { 'allowed' }
}
if ($Request) { return Send-Request ([Text.Encoding]::ASCII.GetString([Convert]::FromBase64String($Request))) }
if ($Probe) {
    Attempt 'request' { Send-Request "choco:--invalid`n" }
    Attempt 'acl' {
        $client = Open-Pipe '.' $service
        try { $client.GetAccessControl().GetSecurityDescriptorSddlForm('Owner,Access') } finally { $client.Dispose() }
    }
    Attempt 'remote' { (Open-Pipe '127.0.0.1' $service).Dispose(); 'allowed' }
    Attempt 'remote-control' { (Open-Pipe '127.0.0.1' 'PackMeshControl').Dispose(); 'allowed' }
    Attempt 'second-server' { [IO.Pipes.NamedPipeServerStream]::new($service, 'InOut', 1).Dispose(); 'allowed' }
    Attempt 'create-file' { [IO.File]::Create("$root\probe.txt").Dispose(); 'allowed' }
    Attempt 'create-temp' { [IO.File]::Create("$root\temp\probe.txt").Dispose(); 'allowed' }
    Attempt 'write-policy' { [IO.File]::Open("$root\policy.json", 'Open', 'Write', 'ReadWrite').Dispose(); 'allowed' }
    Attempt 'read-policy' { [IO.File]::OpenRead("$root\policy.json").Dispose(); 'allowed' }
    Attempt 'service-config' { Test-Service config $service start= auto }
    return
}

if (!$env:CI) { throw 'This test creates accounts and changes a service. Run it only on a disposable machine.' }
function Check($condition, $message) { if (!$condition) { throw $message } }
$password = ConvertTo-SecureString "Pm1!$([guid]::NewGuid())" -AsPlainText -Force
$script = "$env:PUBLIC\packmesh-access-test.ps1"
Copy-Item -LiteralPath $PSCommandPath -Destination $script
foreach ($user in 'pm-paired', 'pm-other') {
    $null = New-LocalUser -Name $user -Password $password
    Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $user
}
function Sid($User) { (Get-LocalUser $User).SID.Value }
# Runs PowerShell as the given account, or as this administrator.
function Run($User, $Arguments) {
    $as = @{}
    if ($User) { $as.Credential = [pscredential]::new("$env:COMPUTERNAME\$User", $password) }
    $out = "$env:RUNNER_TEMP\access.txt"
    $process = Start-Process powershell.exe "-NoProfile -ExecutionPolicy Bypass $Arguments" @as -WorkingDirectory C:\Windows\System32 -RedirectStandardOutput $out -RedirectStandardError "$out.err" -Wait -PassThru
    if ($process.ExitCode) { Get-Content "$out.err" | Out-Host; throw "The process of '$User' failed" }
    Get-Content $out
}
function Probe($User) {
    $results = @{}
    Run $User "-File $script -Probe" | ForEach-Object {
        Write-Host "  $_"
        $key, $value = $_ -split '=', 2
        $results[$key] = $value
    }
    $results
}
# Sent from a separate process of that account. Base64 keeps line ends and spaces.
function Request($User, $Line) {
    (Run $User "-File $script -Request $([Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes($Line)))") -join ' '
}
function Set-Policy($Sid) { Set-Content "$root\policy.json" "{`"sid`":`"$Sid`",`"packages`":[]}" -Encoding UTF8 }

$paired = Sid 'pm-paired'
Stop-Service $service
Set-Policy $paired

# Someone else already owns the pipe name: the service must stop, not share it.
$squatter = [IO.Pipes.NamedPipeServerStream]::new($service, 'InOut', 2)
try { Start-Service $service -ErrorAction Stop } catch { Write-Host "  $($_.Exception.Message)" }
(Get-Service $service).WaitForStatus('Stopped', '00:00:30')
$squatter.Dispose()
Start-Service $service
Write-Host 'PASS occupied pipe name'

# The same permissions without PIPE_REJECT_REMOTE_CLIENTS. It shows that SMB works here.
$security = [IO.Pipes.PipeSecurity]::new()
$security.SetSecurityDescriptorSddlForm("D:P(A;;FA;;;SY)(A;;0x12008b;;;$paired)")
$control = [IO.Pipes.NamedPipeServerStream]::new('PackMeshControl', 'InOut', 1, 'Byte', 'None', 0, 0, $security)

Write-Host 'Paired standard user'
$result = Probe 'pm-paired'
Check ($result['request'] -like 'ERROR*not a valid request*') 'The paired account cannot use the service'
Check ($result['acl'] -ceq "O:BAD:P(A;;FA;;;SY)(A;;0x12008b;;;$paired)") 'Unexpected pipe permissions'
Check ($result['remote-control'] -ceq 'allowed') 'SMB does not work here, so the remote check proves nothing'
Check ($result['remote'] -and $result['remote'] -cne 'allowed') 'The pipe accepts remote clients'
Check ($result['read-policy'] -ceq 'allowed') 'Users cannot read the policy'
foreach ($key in 'second-server', 'create-file', 'create-temp', 'write-policy', 'service-config') {
    Check ($result[$key] -ceq 'denied') "Paired user, ${key}: $($result[$key])"
}
$control.Dispose()

Write-Host 'Other standard user'
$result = Probe 'pm-other'
foreach ($key in 'request', 'acl', 'second-server', 'create-file', 'create-temp', 'write-policy', 'service-config') {
    Check ($result[$key] -ceq 'denied') "Other user, ${key}: $($result[$key])"
}

Write-Host 'Administrator who is not paired'
$result = Probe
foreach ($key in 'request', 'acl', 'second-server') { Check ($result[$key] -ceq 'denied') "Administrator, ${key}: $($result[$key])" }
foreach ($key in 'create-file', 'create-temp', 'write-policy', 'service-config') {
    Check ($result[$key] -ceq 'allowed') "Administrator, ${key}: $($result[$key])"
}
Remove-Item "$root\probe.txt", "$root\temp\probe.txt"
Write-Host 'PASS access by account'

# Nothing below the installation directory may be writable for, or owned by, anyone else.
$trusted = 'S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
$items = @(Get-Item $root) + @(Get-ChildItem $root -Recurse -Force)
foreach ($item in $items) {
    $acl = Get-Acl -LiteralPath $item.FullName
    Check ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -in $trusted) "Owner of $($item.FullName): $($acl.Sddl)"
    foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        $write = [int]$rule.FileSystemRights -band -bnot 0x1200a9
        Check (!$write -or $rule.AccessControlType -eq 'Deny' -or $rule.IdentityReference.Value -in $trusted) "$($item.FullName): $($acl.Sddl)"
    }
}
Write-Host "PASS permissions of $($items.Count) files and directories"

foreach ($line in "cmd:calc`n", "choco:jq --force`n", "choco:jq`r`n", "choco:C:\Users\Public\x`n", "winget:A.B;calc`n",
    "remove choco:chocolatey 2.8.0`n", "remove winget:PackMesh.Agent 1.0`n", "remove winget:Microsoft.AppInstaller 1.0`n",
    "update 0.0.1`n", "update 9999.0.0;calc`n", "update https://example.org/x.msi`n") {
    $answer = Request 'pm-paired' $line
    Write-Host "  $($line.Trim()) -> $answer"
    Check ($answer -like 'ERROR*not a valid request*') "Not refused before execution: $line"
}
# By design the paired account needs no administrator to install a package.
$answer = Request 'pm-paired' "choco:jq`n"
Check ($answer -ceq 'OK' -and (Test-Path C:\ProgramData\chocolatey\lib\jq)) "The paired user cannot install: $answer"
Write-Host 'PASS allowed operations'

# Both changes apply without a restart.
& 'C:\Windows\System32\icacls.exe' "$root\policy.json" /grant '*S-1-5-32-545:(W)' | Out-Null
$answer = Request 'pm-paired' "choco:jq`n"
Check ($answer -like 'ERROR*policy.json*') "A policy that users can change was trusted: $answer"
& 'C:\Windows\System32\icacls.exe' "$root\policy.json" /remove:g '*S-1-5-32-545' | Out-Null
Set-Policy (Sid 'pm-other')
$answer = Request 'pm-paired' "choco:jq`n"
Check ($answer -like 'ERROR*names another account*') "A revoked account was served: $answer"
Write-Host 'PASS unsafe or changed policy'
