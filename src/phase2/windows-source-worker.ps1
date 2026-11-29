$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'windows-source-native.cs') -ReferencedAssemblies 'System.Drawing.dll'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)

while ($null -ne ($line = [Console]::ReadLine())) {
    $command = $null
    try {
        $command = ConvertFrom-Json -InputObject $line
        $handle = [long]$command.handle
        $region = $command.region
        $before = [MahjongWindowsCapture]::Inspect($handle, [uint32]$command.processId,
            $region.x, $region.y, $region.width, $region.height)
        if ($command.op -eq 'capture') {
            $tick = [MahjongWindowsCapture]::GetTickCount64()
            $pixels = [MahjongWindowsCapture]::Pixels($before.left, $before.top, $before.width, $before.height)
            $after = [MahjongWindowsCapture]::Inspect($handle, $before.processId, $region.x, $region.y,
                $region.width, $region.height)
            if ($before.version -ne $after.version) { throw 'capture-geometry-changed' }
            $result = @{ tickMs = $tick; geometry = $after; rgb = [Convert]::ToBase64String($pixels) }
        } elseif ($command.op -eq 'click') {
            if (!$before.foreground -or $before.version -ne $command.version) { throw 'click-target-not-current' }
            $until = [uint64]$command.until
            if ([MahjongWindowsCapture]::GetTickCount64() -ge $until) { throw 'click-deadline-passed' }
            $pixels = [MahjongWindowsCapture]::Pixels($before.left, $before.top, $before.width, $before.height)
            $hash = [Security.Cryptography.SHA256]::Create()
            try { $digest = [Convert]::ToBase64String($hash.ComputeHash($pixels)) }
            finally { $hash.Dispose() }
            if ($digest -cne $command.digest) { throw 'click-frame-pixels-changed' }
            $after = [MahjongWindowsCapture]::Inspect($handle, $before.processId, $region.x, $region.y,
                $region.width, $region.height)
            if (!$after.foreground -or $before.version -ne $after.version) { throw 'click-target-not-current' }
            [MahjongWindowsCapture]::Click($handle, $after, $command.x, $command.y, $until)
            $result = @{ tickMs = [MahjongWindowsCapture]::GetTickCount64()
                x = $after.left + $command.x; y = $after.top + $command.y }
        } else {
            throw 'unknown-window-source-operation'
        }
        $reply = @{ id = $command.id; ok = $true; result = $result }
    } catch {
        $reply = @{ id = $command.id; ok = $false; error = $_.Exception.GetBaseException().Message }
    }
    [Console]::WriteLine((ConvertTo-Json -InputObject $reply -Compress -Depth 5))
}
