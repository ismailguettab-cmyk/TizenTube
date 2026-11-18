# Generates standalone/icon.png (1024x1024) and standalone/icon_16b9.png (1920x1080):
# red rounded "play button" with a white triangle, YouTube style, on a dark background.
#   powershell -ExecutionPolicy Bypass -File tools/make-icons.ps1
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot

function New-RoundedRect([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = 2 * $r
    $p.AddArc($x, $y, $d, $d, 180, 90)
    $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $p.CloseFigure()
    return $p
}

function Draw-PlayButton($g, [float]$cx, [float]$cy, [float]$w) {
    $h = $w * 0.70
    $red = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 255, 0, 51))
    $g.FillPath($red, (New-RoundedRect ($cx - $w / 2) ($cy - $h / 2) $w $h ($h * 0.30)))
    $t = $h * 0.40
    $pts = @(
        (New-Object System.Drawing.PointF(($cx - $t * 0.40), ($cy - $t / 2))),
        (New-Object System.Drawing.PointF(($cx - $t * 0.40), ($cy + $t / 2))),
        (New-Object System.Drawing.PointF(($cx + $t * 0.55), $cy))
    )
    $g.FillPolygon([System.Drawing.Brushes]::White, $pts)
}

function New-Canvas([int]$w, [int]$h) {
    $bmp = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    $g.TextRenderingHint = 'AntiAliasGridFit'
    $g.Clear([System.Drawing.Color]::FromArgb(255, 15, 15, 15))
    return @($bmp, $g)
}

# Square icon
$bmp, $g = New-Canvas 1024 1024
Draw-PlayButton $g 512 512 720
$bmp.Save((Join-Path $root 'standalone\icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()

# 16:9 tile: play button + name
$bmp, $g = New-Canvas 1920 1080
Draw-PlayButton $g 960 430 560
$font = New-Object System.Drawing.Font('Segoe UI Semibold', 110, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$fmt = New-Object System.Drawing.StringFormat
$fmt.Alignment = 'Center'
$g.DrawString('TizenTube', $font, [System.Drawing.Brushes]::White, (New-Object System.Drawing.RectangleF(0, 720, 1920, 200)), $fmt)
$bmp.Save((Join-Path $root 'standalone\icon_16b9.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
"icons written"
