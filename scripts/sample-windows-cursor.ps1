param(
    [Parameter(Mandatory)][string]$OutputPath,
    [ValidateRange(1,600)][int]$Seconds = 60
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$watch = [Diagnostics.Stopwatch]::StartNew()
$writer = [IO.StreamWriter]::new($OutputPath, $false)
try {
    $previous = $null
    $lastRecord = -1000
    while ($watch.Elapsed.TotalSeconds -lt $Seconds) {
        $point = [Windows.Forms.Cursor]::Position
        $moved = $null -ne $previous -and !$point.Equals($previous)
        if ($moved -or $watch.ElapsedMilliseconds - $lastRecord -ge 200) {
            $writer.WriteLine((@{ t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                                  m = $moved } | ConvertTo-Json -Compress))
            $writer.Flush()
            $lastRecord = $watch.ElapsedMilliseconds
        }
        $previous = $point
        Start-Sleep -Milliseconds 8
    }
} finally { $writer.Dispose() }
