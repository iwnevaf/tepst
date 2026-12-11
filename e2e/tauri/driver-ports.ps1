# 初版: Codex / GPT-6.2 Sol / 2026-11-21 (#144)

param(
    [Parameter(Mandatory = $true)][int]$DriverProcessId,
    [Parameter(Mandatory = $true)][int]$DriverPort,
    [Parameter(Mandatory = $true)][int]$NativePort
)

$ErrorActionPreference = 'Stop'
$timer = [Diagnostics.Stopwatch]::StartNew()
while ($timer.Elapsed.TotalSeconds -lt 12) {
    $driver = Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -LocalPort $DriverPort -ErrorAction SilentlyContinue
    $native = Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -LocalPort $NativePort -ErrorAction SilentlyContinue
    if ($null -ne $driver -and $driver.OwningProcess -ne $DriverProcessId) {
        throw "Port $DriverPort belongs to another process."
    }
    if ($null -ne $native) {
        $nativeProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$($native.OwningProcess)"
        if ($nativeProcess.ParentProcessId -ne $DriverProcessId) {
            throw "Port $NativePort belongs to another process."
        }
        if ($null -ne $driver) {
            $native.OwningProcess
            exit 0
        }
    }
    Start-Sleep -Milliseconds 100
}
throw 'The WebDriver processes did not acquire their ports.'
