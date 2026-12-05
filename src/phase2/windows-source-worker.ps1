$ErrorActionPreference = 'Stop'
Add-Type -Path @(
    (Join-Path $PSScriptRoot 'windows-source-native.cs')
    (Join-Path $PSScriptRoot 'windows-overlay-native.cs')
) -ReferencedAssemblies 'System.Drawing.dll','System.Windows.Forms.dll'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$overlayWindow = $null
$overlayState = $null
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
    if ($Guard.kind -isnot [string] -or (!$discardGuard -and !$controlGuard)) { throw 'invalid-click-pixel-guard' }
    Get-RegionDigest $Pixels $Width $Height $Guard @(@{ x = $TargetX; y = $TargetY }) 'invalid-click-pixel-guard'
}

function Get-OverlayRegionDigest([byte[]]$Pixels, [int]$Width, [int]$Height, $Guard, $Marks) {
    if ($Guard.kind -isnot [string] -or $Guard.kind -cne 'practice-overlay-rectangles') { throw 'invalid-overlay-pixel-guard' }
    $points = @(foreach ($mark in $Marks) {
        if ($mark.role -ceq 'tile') { @{ x = $mark.x + [Math]::Floor($mark.width / 2); y = $mark.y + [Math]::Floor($mark.height / 2) } }
    })
    Get-RegionDigest $Pixels $Width $Height $Guard $points 'invalid-overlay-pixel-guard'
}

function Get-RegionDigest([byte[]]$Pixels, [int]$Width, [int]$Height, $Guard, [array]$Points, [string]$Invalid) {
    if ($Guard.regions -isnot [array] -or
        $Guard.regions.Count -lt 1 -or $Guard.regions.Count -gt 32 -or
        $Guard.rgbSha256Base64 -isnot [string] -or $Guard.rgbSha256Base64 -cnotmatch '^[A-Za-z0-9+/]{43}=$') {
        throw $Invalid
    }
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
        $checkedArea = 0
        $covered = [System.Collections.Generic.HashSet[int]]::new()
        foreach ($box in $Guard.regions) {
            if ($box -isnot [array] -or $box.Count -ne 4) { throw $Invalid }
            foreach ($value in $box) {
                if (($value -isnot [int] -and $value -isnot [long]) -or $value -lt 0) {
                    throw $Invalid
                }
            }
            $x, $y, $w, $h = $box
            if (!$w -or !$h -or $x -gt $Width -or $w -gt $Width - $x -or $y -gt $Height -or $h -gt $Height - $y) {
                throw $Invalid
            }
            $checkedArea += $w * $h
            if ($checkedArea -gt $Width * $Height) { throw $Invalid }
            for ($index = 0; $index -lt $Points.Count; $index++) {
                $point = $Points[$index]
                if ($point.x -ge $x -and $point.x -lt $x + $w -and $point.y -ge $y -and $point.y -lt $y + $h) {
                    [void]$covered.Add($index)
                }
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
        if ($covered.Count -ne $Points.Count) { throw $Invalid }
        [void]$hash.TransformFinalBlock([byte[]]::new(0), 0, 0)
        [Convert]::ToBase64String($hash.Hash)
    } finally {
        $hash.Dispose()
    }
}

function Get-OverlayMarks($Items, [int]$Width, [int]$Height, [bool]$Practice) {
    $limit = if ($Practice) { 21 } else { 17 }
    if ($Items -isnot [array] -or !$Items.Count -or $Items.Count -gt $limit) { throw 'invalid-overlay-labels' }
    $tileCount = 0
    $recommendedCount = 0
    $seatAnchors = [System.Collections.Generic.HashSet[string]]::new()
    foreach ($item in $Items) {
        $role = 'tile'
        if ($Practice) {
            if ($item.role -isnot [string] -or $item.recommended -isnot [bool] -or
                @('seat','tile') -cnotcontains $item.role) { throw 'invalid-overlay-labels' }
            $role = $item.role
        }
        $minimumWidth = 6
        $minimumHeight = 6
        $maximumLabel = 18
        if ($role -ceq 'seat') {
            $minimumWidth = 12
            $minimumHeight = 14
            $maximumLabel = 100
            if ($item.anchor -isnot [string] -or @('bottom','left','top','right') -cnotcontains $item.anchor -or
                !$seatAnchors.Add($item.anchor) -or $item.recommended) { throw 'invalid-overlay-labels' }
        } elseif ($Practice) {
            $tileCount++
            if ($item.recommended) { $recommendedCount++ }
            if ($tileCount -gt 17 -or $recommendedCount -gt 1 -or $null -ne $item.anchor) { throw 'invalid-overlay-labels' }
        }
        foreach ($coordinate in @($item.x, $item.y, $item.width, $item.height)) {
            if ($coordinate -isnot [int] -and $coordinate -isnot [long]) { throw 'invalid-overlay-labels' }
        }
        if ($item.x -lt 0 -or $item.x -gt $Width -or $item.y -lt 0 -or $item.y -gt $Height -or
            $item.width -lt $minimumWidth -or $item.width -gt $Width - $item.x -or
            $item.height -lt $minimumHeight -or $item.height -gt $Height - $item.y -or
            $item.label -isnot [string] -or $item.label.Length -gt $maximumLabel -or
            ($Practice -and [string]::IsNullOrWhiteSpace($item.label))) { throw 'invalid-overlay-labels' }
        $mark = [MahjongWindowsOverlay+Mark]::new()
        $mark.x = $item.x
        $mark.y = $item.y
        $mark.width = $item.width
        $mark.height = $item.height
        $mark.label = $item.label
        $mark.recommended = $item.recommended -eq $true
        $mark.practice = $Practice
        $mark.role = $role
        $mark.anchor = $item.anchor
        $mark
    }
}

try { while ($null -ne ($line = [Console]::ReadLine())) {
    $command = $null
    $resume = $false
    $paintStarted = $false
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
        if ($command.op -in @('overlay-clear', 'overlay-release')) {
            if ($overlayWindow) {
                if ($command.op -eq 'overlay-release') {
                    $overlayWindow.Dispose()
                    $overlayWindow = $null
                } else { $overlayWindow.Clear() }
            }
            $overlayState = $null
            [Console]::WriteLine((ConvertTo-Json -InputObject @{ id = $command.id; ok = $true; result = @{ visible = $false } } -Compress))
            continue
        }
        $handle = [long]$command.handle
        $region = $command.region
        if (!$selectedLayout) {
            $selectedLayout = [MahjongWindowsCapture+CropLayout]::new(
                [int]$command.layout.clientWidth, [int]$command.layout.clientHeight, [uint32]$command.layout.dpi)
        }
        if ($command.op -eq 'capture' -and $command.captureMode -ceq 'window') {
            $before = [MahjongWindowsCapture]::InspectWindowContent($handle, [uint32]$command.processId,
                $region.x, $region.y, $region.width, $region.height, $selectedLayout)
            $tick = [MahjongWindowsCapture]::GetTickCount64()
            $pixels = [MahjongWindowsCapture]::WindowPixels($handle, $before, $region.x, $region.y)
            $after = [MahjongWindowsCapture]::InspectWindowContent($handle, $before.processId,
                $region.x, $region.y, $region.width, $region.height, $selectedLayout)
            if ($before.version -ne $after.version) { throw 'capture-geometry-changed' }
            $windowOverlayVisible = $false
            if ($overlayWindow -and $overlayState.keepVisible -and $overlayState.passiveOnly) {
                $windowOverlayVisible = $overlayWindow.RenewVisibleCapture($after.version, $tick, $overlayState.hardUntil)
            }
            [Console]::WriteLine((ConvertTo-Json -InputObject @{ id = $command.id; ok = $true; result = @{
                tickMs = $tick; geometry = $after; rgb = [Convert]::ToBase64String($pixels); overlayVisible = $windowOverlayVisible
            } } -Compress -Depth 5))
            continue
        }
        [long]$excludedOverlay = 0
        if ($overlayWindow) {
            if ($command.op -in @('capture', 'overlay-show') -and $overlayState.keepVisible) {
                $excludedOverlay = $overlayWindow.ExcludedCaptureHandle()
            }
            if ($excludedOverlay -eq 0) { $resume = $overlayWindow.HideForReading() }
        }
        $before = [MahjongWindowsCapture]::InspectCapture($handle, [uint32]$command.processId,
            $region.x, $region.y, $region.width, $region.height, $selectedLayout, $excludedOverlay)
        if ($command.op -eq 'capture') {
            $tick = [MahjongWindowsCapture]::GetTickCount64()
            $pixels = [MahjongWindowsCapture]::Pixels($before.left, $before.top, $before.width, $before.height)
            if ($overlayWindow) { $overlayWindow.AssertClean($before, $pixels, $excludedOverlay) }
            $after = [MahjongWindowsCapture]::InspectCapture($handle, $before.processId, $region.x, $region.y,
                $region.width, $region.height, $selectedLayout, $excludedOverlay)
            if ($before.version -ne $after.version) { throw 'capture-geometry-changed' }
            $result = @{ tickMs = $tick; geometry = $after; rgb = [Convert]::ToBase64String($pixels) }
            if ($overlayWindow) {
                $guarded = $null -ne $overlayState.guard
                $retained = $excludedOverlay -ne 0
                $passiveRetention = $retained -and $overlayState.passiveOnly
                # Keep fixed seat captions through changes in the board pixels.
                # Live recommendations still require exact pixels.
                $checkContent = ($resume -or $retained) -and !$passiveRetention
                $digest = if (!$checkContent) { $null }
                    elseif ($guarded) { Get-OverlayRegionDigest $pixels $after.width $after.height $overlayState.guard $overlayState.marks }
                    else { Get-FrameDigest $pixels }
                if ((!$after.foreground -and !$passiveRetention) -or ($checkContent -and $digest -cne $overlayState.digest)) {
                    $overlayWindow.Clear()
                    $overlayState = $null
                    $resume = $false
                    $retained = $false
                }
                if ($guarded) {
                    $result.overlayVisible = if ($retained) {
                        $overlayWindow.RenewVisibleCapture($after.version, $tick, $overlayState.hardUntil)
                    } else { $resume -and $overlayWindow.Resume($true) }
                    $resume = $false
                }
            }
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
                $overlayState = $null
                $resume = $false
            }
            $result = @{ tickMs = [MahjongWindowsCapture]::GetTickCount64()
                x = $after.left + $command.x; y = $after.top + $command.y }
            if ($null -ne $guardDigest) { $result.pixelGuardRgbSha256Base64 = $guardDigest }
        } elseif ($command.op -eq 'overlay-show') {
            if (!$before.foreground -or $before.version -ne $command.version) { throw 'overlay-target-not-current' }
            $guarded = $command.practiceOverlay -is [bool] -and $command.practiceOverlay
            if ($guarded -ne ($null -ne $command.pixelGuard)) { throw 'invalid-overlay-pixel-guard' }
            $until = [uint64]$command.until
            if ([MahjongWindowsCapture]::GetTickCount64() -ge $until) { throw 'overlay-expired-before-paint' }
            $marks = @(Get-OverlayMarks $command.marks $before.width $before.height $guarded)
            if (!$overlayWindow) { $overlayWindow = [MahjongWindowsOverlay]::new() }
            $pixels = [MahjongWindowsCapture]::Pixels($before.left, $before.top, $before.width, $before.height)
            $overlayWindow.AssertClean($before, $pixels, $excludedOverlay)
            if ($guarded -and $command.captureMode -ceq 'window') {
                $content = [MahjongWindowsCapture]::InspectWindowContent($handle, $before.processId,
                    $region.x, $region.y, $region.width, $region.height, $selectedLayout)
                if (!$content.foreground -or $content.version -ne $command.version) { throw 'overlay-target-not-current' }
                $pixels = [MahjongWindowsCapture]::WindowPixels($handle, $content, $region.x, $region.y)
            }
            $digest = if ($guarded) { Get-OverlayRegionDigest $pixels $before.width $before.height $command.pixelGuard $marks }
                else { Get-FrameDigest $pixels }
            $expected = if ($guarded) { $command.pixelGuard.rgbSha256Base64 } else { $command.digest }
            if ($digest -cne $expected) { throw 'overlay-frame-pixels-changed' }
            $after = [MahjongWindowsCapture]::InspectCapture($handle, $before.processId, $region.x, $region.y,
                $region.width, $region.height, $selectedLayout, $excludedOverlay)
            if (!$after.foreground -or $before.version -ne $after.version) { throw 'overlay-target-not-current' }
            $paintStarted = $true
            $visible = $overlayWindow.Update($handle, $after.processId, $region.x, $region.y,
              $after, [MahjongWindowsOverlay+Mark[]]@($marks), $until)
            $overlayState = if ($visible) { @{ digest = $digest; guard = $command.pixelGuard; marks = $marks;
                passiveOnly = $guarded -and @($marks | Where-Object { $_.role -ceq 'tile' }).Count -eq 0;
                keepVisible = $false; hardUntil = $until } } else { $null }
            $resume = $false
            $result = @{ visible = $visible; markers = $command.marks.Count }
            if ($guarded) {
                if (!$visible) { $result.markers = 0 }
                else {
                    $presented = $overlayWindow.ReadPresentation()
                    $result.presentedTickMs = $presented.tickMs
                    $result.presentation = $presented.marks
                    $result.pixelGuardRgbSha256Base64 = $digest
                    if ($command.retainAcrossCapture -is [bool] -and $command.retainAcrossCapture) {
                        $hasRecommendation = @($marks | Where-Object { $_.recommended }).Count -gt 0
                        $validHardDeadline = ($command.overlayHardUntil -is [long] -or $command.overlayHardUntil -is [int]) -and
                            $command.overlayHardUntil -ge $until -and [uint64]$command.overlayHardUntil -le $until + 5000
                        if (!$hasRecommendation -or $validHardDeadline) {
                            $overlayState.hardUntil = if ($hasRecommendation) { [uint64]$command.overlayHardUntil } else { [uint64]0 }
                            $overlayState.keepVisible = $overlayWindow.KeepVisibleForCapture($after, $pixels)
                            $result.captureExcluded = $overlayState.keepVisible
                            if (!$overlayState.keepVisible) { $result.captureExclusionFailure = $overlayWindow.CaptureExclusionFailure }
                        }
                    }
                }
            }
        } else {
            throw 'unknown-window-source-operation'
        }
        $reply = @{ id = $command.id; ok = $true; result = $result }
    } catch {
        $failure = $_.Exception.GetBaseException()
        $temporaryOcclusion = $command.op -eq 'capture' -and $failure.Message -eq 'capture-region-occluded' -and
            $failure.Data['occludingProcess'] -eq $command.processId
        $replacementNotPainted = $command.op -eq 'overlay-show' -and !$paintStarted -and
            ($failure.Message -eq 'overlay-frame-pixels-changed' -or
            ($failure.Message -eq 'capture-region-occluded' -and
                $failure.Data['occludingProcess'] -eq $command.processId))
        $keptPassive = ($temporaryOcclusion -or $replacementNotPainted) -and $overlayState.passiveOnly -and
            $null -ne $overlayWindow -and $overlayWindow.IsPassiveVisible()
        if (!$keptPassive) {
            if ($overlayWindow) { try { $overlayWindow.Clear() } catch {} }
            $overlayState = $null
        }
        $resume = $false
        $reply = @{ id = $command.id; ok = $false; error = $failure.Message }
        if ($failure.Data.Contains('occludingWindow')) {
            $reply.captureDetails = @{ window = $failure.Data['occludingWindow']; processId = $failure.Data['occludingProcess'];
                overlayRetained = $keptPassive }
        } elseif ($keptPassive) {
            $reply.captureDetails = @{ overlayRetained = $true }
        }
    }
    if ($resume) { [void]$overlayWindow.Resume($false) }
    [Console]::WriteLine((ConvertTo-Json -InputObject $reply -Compress -Depth 5))
} } finally {
    if ($overlayWindow) { $overlayWindow.Dispose() }
}
