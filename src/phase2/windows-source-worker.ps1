$ErrorActionPreference = 'Stop'
Add-Type -Path @(
    (Join-Path $PSScriptRoot 'windows-source-native.cs')
    (Join-Path $PSScriptRoot 'windows-overlay-native.cs')
) -ReferencedAssemblies 'System.Drawing.dll','System.Windows.Forms.dll'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$overlayWindow = $null
$overlayDigest = $null
$selectedLayout = $null

function Get-FrameDigest([byte[]]$Pixels) {
    $hash = [Security.Cryptography.SHA256]::Create()
    try { [Convert]::ToBase64String($hash.ComputeHash($Pixels)) }
    finally { $hash.Dispose() }
}

function Get-ClickRegionDigest([byte[]]$Pixels, [int]$Width, [int]$Height, $Guard, [int]$TargetX, [int]$TargetY, $PracticeControl) {
    $discardGuard = $Guard.kind -ceq 'practice-discard-rectangles' -and $null -eq $PracticeControl
    $practiceControls = @('open-table', 'start', 'pass', 'chi', 'peng', 'kong', 'hu', 'ting', 'cancel-ting', 'chi-option', 'back', 'next-round')
    $controlGuard = $Guard.kind -ceq 'practice-control-rectangles' -and $PracticeControl -is [string] -and
        $practiceControls -ccontains $PracticeControl
    if ($Guard.kind -isnot [string] -or (!$discardGuard -and !$controlGuard) -or $Guard.regions -isnot [array] -or
        $Guard.regions.Count -lt 1 -or $Guard.regions.Count -gt 32 -or
        $Guard.rgbSha256Base64 -isnot [string] -or $Guard.rgbSha256Base64 -cnotmatch '^[A-Za-z0-9+/]{43}=$') {
        throw 'invalid-click-pixel-guard'
    }
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
        $checkedArea = 0
        $targetCovered = $false
        foreach ($box in $Guard.regions) {
            if ($box -isnot [array] -or $box.Count -ne 4) { throw 'invalid-click-pixel-guard' }
            foreach ($value in $box) {
                if (($value -isnot [int] -and $value -isnot [long]) -or $value -lt 0) {
                    throw 'invalid-click-pixel-guard'
                }
            }
            $x, $y, $w, $h = $box
            if (!$w -or !$h -or $x -gt $Width -or $w -gt $Width - $x -or $y -gt $Height -or $h -gt $Height - $y) {
                throw 'invalid-click-pixel-guard'
            }
            $checkedArea += $w * $h
            if ($checkedArea -gt $Width * $Height) { throw 'invalid-click-pixel-guard' }
            if ($TargetX -ge $x -and $TargetX -lt $x + $w -and $TargetY -ge $y -and $TargetY -lt $y + $h) {
                $targetCovered = $true
            }
            if ($w -eq $Width) {
                [void]$hash.TransformBlock($Pixels, $y * $Width * 3, $h * $Width * 3, $null, 0)
                continue
            }
            $lineBytes = $w * 3
            for ($row = $y; $row -lt $y + $h; $row++) {
                $offset = ($row * $Width + $x) * 3
                [void]$hash.TransformBlock($Pixels, $offset, $lineBytes, $null, 0)
            }
        }
        if (!$targetCovered) { throw 'invalid-click-pixel-guard' }
        [void]$hash.TransformFinalBlock([byte[]]::new(0), 0, 0)
        [Convert]::ToBase64String($hash.Hash)
    } finally {
        $hash.Dispose()
    }
}

try { while ($null -ne ($line = [Console]::ReadLine())) {
    $command = $null
    $resume = $false
    try {
        $command = ConvertFrom-Json -InputObject $line
        if ($command.op -eq 'list-targets' -or $command.op -eq 'describe-target') {
            try {
                if ($command.op -eq 'list-targets') {
                    $metadata = @{ targets = @([MahjongWindowsCapture]::ListTargets()) }
                } else {
                    $metadata = [MahjongWindowsCapture]::DescribeTarget([long]$command.handle, [uint32]$command.processId)
                }
                $reply = @{ id = $command.id; ok = $true; result = $metadata }
            } catch {
                $reply = @{ id = $command.id; ok = $false; error = $_.Exception.GetBaseException().Message }
            }
            [Console]::WriteLine((ConvertTo-Json -InputObject $reply -Compress -Depth 5))
            continue
        }
        if ($command.op -eq 'overlay-prepare') {
            if (!$overlayWindow) { $overlayWindow = [MahjongWindowsOverlay]::new() }
            [Console]::WriteLine((ConvertTo-Json -InputObject @{ id = $command.id; ok = $true; result = @{ ready = $true } } -Compress))
            continue
        }
        if ($command.op -eq 'overlay-clear') {
            if ($overlayWindow) { $overlayWindow.Clear() }
            $overlayDigest = $null
            [Console]::WriteLine((ConvertTo-Json -InputObject @{ id = $command.id; ok = $true; result = @{ visible = $false } } -Compress))
            continue
        }
        $handle = [long]$command.handle
        $region = $command.region
        if (!$selectedLayout) {
            $selectedLayout = [MahjongWindowsCapture+CropLayout]::new(
                [int]$command.layout.clientWidth, [int]$command.layout.clientHeight, [uint32]$command.layout.dpi)
        }
        if ($overlayWindow) { $resume = $overlayWindow.HideForReading() }
        $before = [MahjongWindowsCapture]::Inspect($handle, [uint32]$command.processId,
            $region.x, $region.y, $region.width, $region.height, $selectedLayout)
        if ($command.op -eq 'capture') {
            $tick = [MahjongWindowsCapture]::GetTickCount64()
            $pixels = [MahjongWindowsCapture]::Pixels($before.left, $before.top, $before.width, $before.height)
            if ($overlayWindow) { $overlayWindow.AssertClean($before, $pixels) }
            $after = [MahjongWindowsCapture]::Inspect($handle, $before.processId, $region.x, $region.y,
                $region.width, $region.height, $selectedLayout)
            if ($before.version -ne $after.version) { throw 'capture-geometry-changed' }
            if ($overlayWindow -and (!$after.foreground -or
                ($resume -and (Get-FrameDigest $pixels) -cne $overlayDigest))) {
                $overlayWindow.Clear()
                $overlayDigest = $null
                $resume = $false
            }
            $result = @{ tickMs = $tick; geometry = $after; rgb = [Convert]::ToBase64String($pixels) }
        } elseif ($command.op -eq 'click') {
            if (!$before.foreground -or $before.version -ne $command.version) { throw 'click-target-not-current' }
            $until = [uint64]$command.until
            if ([MahjongWindowsCapture]::GetTickCount64() -ge $until) { throw 'click-deadline-passed' }
            $pixels = [MahjongWindowsCapture]::Pixels($before.left, $before.top, $before.width, $before.height)
            if ($overlayWindow) { $overlayWindow.AssertClean($before, $pixels) }
            $guardDigest = $null
            if ($null -ne $command.pixelGuard) {
                if ($command.clickMode -cne 'window') { throw 'invalid-click-pixel-guard' }
                $guardDigest = Get-ClickRegionDigest $pixels $before.width $before.height `
                    $command.pixelGuard $command.x $command.y $command.practiceControl
                if ($guardDigest -cne $command.pixelGuard.rgbSha256Base64) { throw 'click-frame-pixels-changed' }
            } elseif ($null -ne $command.practiceControl) {
                throw 'invalid-click-pixel-guard'
            } elseif ((Get-FrameDigest $pixels) -cne $command.digest) {
                throw 'click-frame-pixels-changed'
            }
            $after = [MahjongWindowsCapture]::Inspect($handle, $before.processId, $region.x, $region.y,
                $region.width, $region.height, $selectedLayout)
            if (!$after.foreground -or $before.version -ne $after.version) { throw 'click-target-not-current' }
            [MahjongWindowsCapture]::Click($handle, $after, $region.x, $region.y, $command.x, $command.y, $until, $selectedLayout,
                ($command.clickMode -eq 'window'))
            if ($overlayWindow) {
                try { $overlayWindow.Clear() } catch {}
                $overlayDigest = $null
                $resume = $false
            }
            $result = @{ tickMs = [MahjongWindowsCapture]::GetTickCount64()
                x = $after.left + $command.x; y = $after.top + $command.y }
            if ($null -ne $guardDigest) { $result.pixelGuardRgbSha256Base64 = $guardDigest }
        } elseif ($command.op -eq 'overlay-show') {
            if (!$before.foreground -or $before.version -ne $command.version) { throw 'overlay-target-not-current' }
            if (!$command.marks -or $command.marks.Count -gt 17) { throw 'invalid-overlay-labels' }
            $until = [uint64]$command.until
            if ([MahjongWindowsCapture]::GetTickCount64() -ge $until) { throw 'overlay-expired-before-paint' }
            if (!$overlayWindow) { $overlayWindow = [MahjongWindowsOverlay]::new() }
            $marks = foreach ($item in $command.marks) {
                if ($item.x -lt 0 -or $item.y -lt 0 -or $item.width -lt 6 -or $item.height -lt 6 -or
                    $item.x + $item.width -gt $before.width -or $item.y + $item.height -gt $before.height -or $item.label.Length -gt 18) {
                    throw 'invalid-overlay-labels'
                }
                $mark = [MahjongWindowsOverlay+Mark]::new()
                $mark.x = $item.x
                $mark.y = $item.y
                $mark.width = $item.width
                $mark.height = $item.height
                $mark.label = $item.label
                $mark.recommended = $item.recommended
                $mark
            }
            $pixels = [MahjongWindowsCapture]::Pixels($before.left, $before.top, $before.width, $before.height)
            $overlayWindow.AssertClean($before, $pixels)
            $digest = Get-FrameDigest $pixels
            if ($digest -cne $command.digest) { throw 'overlay-frame-pixels-changed' }
            $after = [MahjongWindowsCapture]::Inspect($handle, $before.processId, $region.x, $region.y,
                $region.width, $region.height, $selectedLayout)
            if (!$after.foreground -or $before.version -ne $after.version) { throw 'overlay-target-not-current' }
            $visible = $overlayWindow.Update($handle, $after.processId, $region.x, $region.y,
              $after, [MahjongWindowsOverlay+Mark[]]@($marks), $until)
            $overlayDigest = if ($visible) { $digest } else { $null }
            $resume = $false
            $result = @{ visible = $visible; markers = $command.marks.Count }
        } else {
            throw 'unknown-window-source-operation'
        }
        $reply = @{ id = $command.id; ok = $true; result = $result }
    } catch {
        if ($overlayWindow) { try { $overlayWindow.Clear() } catch {} }
        $overlayDigest = $null
        $resume = $false
        $reply = @{ id = $command.id; ok = $false; error = $_.Exception.GetBaseException().Message }
    }
    if ($resume) { $overlayWindow.Resume() }
    [Console]::WriteLine((ConvertTo-Json -InputObject $reply -Compress -Depth 5))
} } finally {
    if ($overlayWindow) { $overlayWindow.Dispose() }
}
