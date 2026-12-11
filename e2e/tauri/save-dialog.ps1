# 初版: Codex / GPT-6.2 Sol / 2026-11-21 (#144)

param(
    [Parameter(Mandatory = $true)][string]$Application,
    [Parameter(Mandatory = $true)][string]$PdfPath,
    [Parameter(Mandatory = $true)][int]$NativeProcessId
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class SaveDialog {
    private delegate bool EnumWindowCallback(IntPtr window, IntPtr param);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowCallback callback, IntPtr param);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out int processId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);

    public static IntPtr FindWindow(int processId) {
        IntPtr dialog = IntPtr.Zero;
        EnumWindows((window, _) => {
            GetWindowThreadProcessId(window, out int ownerProcessId);
            if (ownerProcessId != processId) return true;
            var name = new StringBuilder(32);
            GetClassName(window, name, name.Capacity);
            if (name.ToString() != "#32770") return true;
            dialog = window;
            return false;
        }, IntPtr.Zero);
        return dialog;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr SendMessageTimeout(
        IntPtr window, uint message, IntPtr wParam, string text,
        uint flags, uint timeout, out UIntPtr result);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr SendMessageTimeout(
        IntPtr window, uint message, IntPtr wParam, IntPtr lParam,
        uint flags, uint timeout, out UIntPtr result);
}
'@

$automation = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
$processes = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$NativeProcessId" | Where-Object ExecutablePath -EQ $Application)
if ($processes.Count -ne 1) {
    throw "Expected one test application at $Application, found $($processes.Count)."
}
# 親を持つモーダルは UI Automation のデスクトップ直下に現れないので、Win32 で列挙する。
# Windows の共通ファイルダイアログを、言語に依存しない UI Automation ID で操作する。
$fileNameCondition = [System.Windows.Automation.AndCondition]::new(
    [System.Windows.Automation.PropertyCondition]::new($automation::AutomationIdProperty, '1001'),
    [System.Windows.Automation.PropertyCondition]::new($automation::ClassNameProperty, 'Edit')
)
$saveCondition = [System.Windows.Automation.AndCondition]::new(
    [System.Windows.Automation.PropertyCondition]::new($automation::AutomationIdProperty, '1'),
    [System.Windows.Automation.PropertyCondition]::new($automation::ClassNameProperty, 'Button')
)
$timer = [Diagnostics.Stopwatch]::StartNew()
while ($timer.Elapsed.TotalSeconds -lt 30) {
    $dialogHandle = [SaveDialog]::FindWindow($processes[0].ProcessId)
    if ($dialogHandle -ne [IntPtr]::Zero) {
        $dialog = $automation::FromHandle($dialogHandle)
        $fileName = $dialog.FindFirst($scope::Descendants, $fileNameCondition)
        $save = $dialog.FindFirst($scope::Descendants, $saveCondition)
        if ($null -ne $fileName -and $null -ne $save -and $save.Current.IsEnabled) {
            # 標準の Edit・Button が UI Automation のパターンを公開しない Windows でも操作できる。
            $result = [UIntPtr]::Zero
            $fileNameHandle = [IntPtr]$fileName.Current.NativeWindowHandle
            $saveHandle = [IntPtr]$save.Current.NativeWindowHandle
            # WM_SETTEXT、WM_COMMAND (BN_CLICKED / IDOK)。操作対象のダイアログだけに送る。
            $setText = [SaveDialog]::SendMessageTimeout($fileNameHandle, 0x000C, [IntPtr]::Zero, $PdfPath, 2, 5000, [ref]$result)
            if ($setText -eq [IntPtr]::Zero -or $result -eq [UIntPtr]::Zero) {
                throw 'Could not enter the PDF path in the Windows Save dialog.'
            }
            $submit = [SaveDialog]::SendMessageTimeout($dialogHandle, 0x0111, [IntPtr]1, $saveHandle, 2, 5000, [ref]$result)
            if ($submit -eq [IntPtr]::Zero) {
                throw 'Could not submit the Windows Save dialog.'
            }
            exit 0
        }
    }
    Start-Sleep -Milliseconds 100
}
$processCondition = [System.Windows.Automation.PropertyCondition]::new($automation::ProcessIdProperty, [int]$processes[0].ProcessId)
$windows = $automation::RootElement.FindAll($scope::Children, $processCondition)
$descriptions = $windows | ForEach-Object { "$($_.Current.ClassName): $($_.Current.Name)" }
throw "The Windows Save dialog did not become ready. Application windows: $($descriptions -join ', ')."
