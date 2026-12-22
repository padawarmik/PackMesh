$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$session = New-Object -ComObject Microsoft.Update.Session
$searcher = $session.CreateUpdateSearcher()
$searcher.Online = $false
# Security Updates classification, independent of the Windows display language.
$result = $searcher.Search("IsInstalled=0 and Type='Software' and CategoryIDs contains '0fa1201d-4330-4fa8-8ae9-b877473b6441'")
if ($result.ResultCode -ne 2) { exit 1 }
$updates = $result.Updates
$rows = @(for ($i = 0; $i -lt [Math]::Min(512, $updates.Count); $i++) {
    $update = $updates.Item($i)
    $ids = @()
    try {
        $cves = $update.CveIDs
        $ids = @(for ($j = 0; $j -lt [Math]::Min(128, $cves.Count); $j++) {
            [string]$cves.Item($j)
        })
    } catch { $ids = @() } # Optional on older WUA interfaces.
    $kb = $update.KBArticleIDs
    @{
        title = [string]$update.Title
        kb = @(for ($j = 0; $j -lt $kb.Count; $j++) { [string]$kb.Item($j) })
        cves = $ids
        severity = [string]$update.MsrcSeverity
    }
})
ConvertTo-Json -InputObject $rows -Depth 4 -Compress
