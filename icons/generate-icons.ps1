# Regenerates the three placeholder PNG icons (no dependencies beyond Windows).
Add-Type -AssemblyName System.Drawing

function New-RoundedRectPath([int]$size, [int]$diameter) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = [double]$diameter
  $s = [double]$size
  $path.AddArc([double]0, [double]0, $d, $d, 180, 90)
  $path.AddArc($s - $d, 0, $d, $d, 270, 90)
  $path.AddArc($s - $d, $s - $d, $d, $d, 0, 90)
  $path.AddArc(0, $s - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function New-Icon([int]$size, [string]$outputPath) {
  $scale = 4
  $s = $size * $scale
  $bitmap = [System.Drawing.Bitmap]::new($s, $s)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $graphics.Clear([System.Drawing.Color]::FromArgb(0, 0, 0, 0))

  $background = New-RoundedRectPath $s ([int]($s * 0.24))
  $brush = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(255, 19, 21, 28))
  $graphics.FillPath($brush, $background)

  $accent = [System.Drawing.Color]::FromArgb(255, 255, 193, 7)
  $pen = [System.Drawing.Pen]::new($accent, [single]($s * 0.075))
  $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round

  $margin = [single]($s * 0.28)
  $length = [single]($s * 0.17)
  $right = [single]($s - $margin)

  # Four viewfinder corners.
  $graphics.DrawLine($pen, $margin, $margin + $length, $margin, $margin)
  $graphics.DrawLine($pen, $margin, $margin, $margin + $length, $margin)
  $graphics.DrawLine($pen, $right - $length, $margin, $right, $margin)
  $graphics.DrawLine($pen, $right, $margin, $right, $margin + $length)
  $graphics.DrawLine($pen, $right, $right - $length, $right, $right)
  $graphics.DrawLine($pen, $right, $right, $right - $length, $right)
  $graphics.DrawLine($pen, $margin + $length, $right, $margin, $right)
  $graphics.DrawLine($pen, $margin, $right, $margin, $right - $length)

  $dot = [single]($s * 0.055)
  $center = [single]($s / 2)
  $graphics.FillEllipse(
    [System.Drawing.SolidBrush]::new($accent),
    $center - $dot, $center - $dot, $dot * 2, $dot * 2
  )

  $final = [System.Drawing.Bitmap]::new($size, $size)
  $finalGraphics = [System.Drawing.Graphics]::FromImage($final)
  $finalGraphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $finalGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $finalGraphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $finalGraphics.DrawImage($bitmap, 0, 0, $size, $size)
  $final.Save($outputPath, [System.Drawing.Imaging.ImageFormat]::Png)

  $finalGraphics.Dispose()
  $final.Dispose()
  $graphics.Dispose()
  $bitmap.Dispose()
  $pen.Dispose()
  $brush.Dispose()
  $background.Dispose()
}

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
New-Icon 16 (Join-Path $root 'icon16.png')
New-Icon 48 (Join-Path $root 'icon48.png')
New-Icon 128 (Join-Path $root 'icon128.png')
Write-Output 'Icons generated.'
