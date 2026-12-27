# Moves the app's real window: reads "width height" lines (physical pixels), answers with the size Windows then reports.
param([int]$AppPid)
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class QW {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }
  [DllImport("user32.dll")] public static extern IntPtr SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr w, int x, int y, int cx, int cy, bool paint);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr w, int how);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr w, out RECT r);
}
"@
[void][QW]::SetProcessDpiAwarenessContext([IntPtr](-4))
$w = [IntPtr]::Zero
foreach ($i in 1..60) { $w = (Get-Process -Id $AppPid).MainWindowHandle; if ($w -ne [IntPtr]::Zero) { break }; Start-Sleep -Milliseconds 500 }
if ($w -eq [IntPtr]::Zero) { [Console]::Out.WriteLine("NO WINDOW"); exit 1 }
[Console]::Out.WriteLine("ready"); [Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $a = $line.Split(" ")
  if ($a[0] -eq "max") { [void][QW]::ShowWindow($w, 3) } else { [void][QW]::ShowWindow($w, 9); [void][QW]::MoveWindow($w, 0, 0, [int]$a[0], [int]$a[1], $true) }
  $r = New-Object QW+RECT; [void][QW]::GetWindowRect($w, [ref]$r)
  [Console]::Out.WriteLine("$($r.R - $r.L) $($r.B - $r.T)"); [Console]::Out.Flush()
}
