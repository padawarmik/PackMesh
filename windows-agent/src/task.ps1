$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$task = Get-ScheduledTask -TaskName 'PackMeshPoll'
$info = $task | Get-ScheduledTaskInfo
$ran = $null
$ok = $null
# 0x41303: the task has not run yet. 0x41301: it is running now.
if ($info.LastTaskResult -ne 0x41303 -and $info.LastRunTime) {
    $ran = [DateTimeOffset]::new($info.LastRunTime).ToUnixTimeSeconds()
    if ($info.LastTaskResult -ne 0x41301) { $ok = $info.LastTaskResult -eq 0 }
}
ConvertTo-Json -Compress -InputObject @{ enabled = ([int]$task.State -ne 1); ran = $ran; ok = $ok }
