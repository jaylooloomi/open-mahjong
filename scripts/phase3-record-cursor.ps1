param(
    [Parameter(Mandatory)][string]$OutputPath,
    [ValidateRange(1,1800)][int]$Seconds = 300
)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class PhaseThreeCursor
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Point
    {
        public Int32 X;
        public Int32 Y;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool GetPhysicalCursorPos(out Point point);

    public static bool TryRead(out Int32 x, out Int32 y)
    {
        Point point;
        bool read = GetPhysicalCursorPos(out point);
        x = point.X;
        y = point.Y;
        return read;
    }
}
'@

$resolvedOutput = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
$parent = [IO.Path]::GetDirectoryName($resolvedOutput)
if (![IO.Directory]::Exists($parent)) {
    throw "Create the evidence directory before starting the cursor recorder."
}

[int]$previousX = 0
[int]$previousY = 0
if (![PhaseThreeCursor]::TryRead([ref]$previousX, [ref]$previousY)) {
    throw "Windows cannot read the cursor in this desktop session."
}

$file = [IO.FileStream]::new($resolvedOutput, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
try {
    $writer = [IO.StreamWriter]::new($file, [Text.UTF8Encoding]::new($false))
    try {
        $previousTimestamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $writer.WriteLine((@{ t = $previousTimestamp; m = $false } | ConvertTo-Json -Compress))
        $writer.Flush()
        [Console]::Out.WriteLine((@{ type = 'phase3-cursor-ready'; output = $resolvedOutput
            startedAt = $previousTimestamp } | ConvertTo-Json -Compress))

        $watch = [Diagnostics.Stopwatch]::StartNew()
        $lastRecordAt = 0
        $pendingMove = $false
        [int]$currentX = 0
        [int]$currentY = 0
        while ($watch.Elapsed.TotalSeconds -lt $Seconds) {
            Start-Sleep -Milliseconds 8
            if (![PhaseThreeCursor]::TryRead([ref]$currentX, [ref]$currentY)) {
                throw "Lost access to the Windows cursor before sampling completed."
            }

            $pendingMove = $pendingMove -or $currentX -ne $previousX -or $currentY -ne $previousY
            $previousX = $currentX
            $previousY = $currentY
            $elapsed = $watch.ElapsedMilliseconds
            if (!$pendingMove -and $elapsed - $lastRecordAt -lt 125 -and $elapsed -lt $Seconds * 1000) {
                continue
            }

            $timestamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            if ($timestamp -lt $previousTimestamp) {
                throw "Windows UTC time moved backward during the cursor recording."
            }
            if ($timestamp -eq $previousTimestamp) {
                continue
            }
            $writer.WriteLine((@{ t = $timestamp; m = $pendingMove } | ConvertTo-Json -Compress))
            $writer.Flush()
            $pendingMove = $false
            $previousTimestamp = $timestamp
            $lastRecordAt = $elapsed
        }
    }
    finally {
        $writer.Dispose()
    }
}
finally {
    $file.Dispose()
}
