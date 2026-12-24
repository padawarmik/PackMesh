# Opens the real desktop app. CI machines have no GPU driver, like most virtual machines.
param([Parameter(Mandatory)][string]$Exe)
$ErrorActionPreference = 'Stop'
$exe = (Resolve-Path -LiteralPath $Exe).Path
$log = Join-Path $env:RUNNER_TEMP 'packmesh-gui.log'

$window = Start-Process $exe -PassThru -RedirectStandardError $log
try {
    $deadline = (Get-Date).AddSeconds(60)
    do {
        Start-Sleep -Milliseconds 500
        $window.Refresh()
        if ($window.HasExited) { throw "The window closed with code $($window.ExitCode): $(Get-Content $log -Raw)" }
        if ((Get-Date) -gt $deadline) { throw 'No window appeared.' }
    } until ($window.MainWindowTitle -ceq 'PackMesh')
    # A renderer error can also end the process on the first frames.
    Start-Sleep -Seconds 5
    $window.Refresh()
    if ($window.HasExited) { throw "The window closed after opening: $(Get-Content $log -Raw)" }
    if (!$window.Responding) { throw 'The window does not respond.' }
    Add-Type -AssemblyName System.Drawing, System.Windows.Forms
    $screen = [Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bitmap = [Drawing.Bitmap]::new($screen.Width, $screen.Height)
    [Drawing.Graphics]::FromImage($bitmap).CopyFromScreen(0, 0, 0, 0, $bitmap.Size)
    $bitmap.Save((Join-Path $env:RUNNER_TEMP 'packmesh-gui.png'))
    Write-Host 'PASS window'

    # Opening the app also starts the tray icon in its own process.
    $tray = Get-CimInstance Win32_Process -Filter "Name='packmesh-gui.exe'" | Where-Object { $_.CommandLine -like '*--tray*' }
    if (!$tray) { throw 'The tray icon is not running.' }
    Write-Host 'PASS tray'
} finally {
    Get-Process packmesh-gui -ErrorAction SilentlyContinue | Stop-Process -Force
}
