$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Path (Join-Path $PSScriptRoot 'windows-target-picker.cs') -ReferencedAssemblies System.Windows.Forms, System.Drawing
$selected = [MahjongTargetPicker]::Pick()
if ($selected) {
    $region = $selected.region
    [Console]::WriteLine((ConvertTo-Json -Compress -InputObject @{
        handle = $selected.handle; processId = $selected.processId
        region = @{ x = $region.X; y = $region.Y; width = $region.Width; height = $region.Height }
        layout = @{ clientWidth = $selected.client.Width; clientHeight = $selected.client.Height; dpi = $selected.dpi }
    }))
}
