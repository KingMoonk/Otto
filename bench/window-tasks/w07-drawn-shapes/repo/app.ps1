Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

# Activity log: one JSON object per line.
function Write-Log($entry) { if ($env:APP_LOG) { Add-Content -LiteralPath $env:APP_LOG -Value ($entry | ConvertTo-Json -Compress) } }
function Add-Control($type, $props, $parent = $form) {
  $c = New-Object "Windows.Forms.$type" -Property $props
  $parent.Controls.Add($c)
  $c
}

$form = New-Object Windows.Forms.Form -Property @{ Text = 'Shapes'; ClientSize = '600,400'; StartPosition = 'CenterScreen' }

$random = if ($env:APP_SEED) { New-Object Random ([int]$env:APP_SEED + 700) } else { New-Object Random }
$shapes = 'red circle', 'red square', 'blue circle', 'blue square', 'green circle', 'green square' | Sort-Object { $random.Next() }
$script:picked = @()
$size = 90

# Two rows of three.
function Get-Corner($i) { @((55 + 200 * ($i % 3)), (50 + 170 * [Math]::Floor($i / 3))) }

$form.BackColor = 'White'
$form.Add_Paint({
  param($sender, $e)
  $e.Graphics.SmoothingMode = 'AntiAlias'
  for ($i = 0; $i -lt $shapes.Count; $i++) {
    $colour, $kind = $shapes[$i] -split ' '
    $x, $y = Get-Corner $i
    $brush = New-Object Drawing.SolidBrush ([Drawing.Color]::FromName($colour))
    if ($kind -eq 'circle') { $e.Graphics.FillEllipse($brush, $x, $y, $size, $size) } else { $e.Graphics.FillRectangle($brush, $x, $y, $size, $size) }
    $brush.Dispose()
    if ($script:picked -contains $i) { $e.Graphics.DrawRectangle([Drawing.Pens]::Black, $x - 8, $y - 8, $size + 16, $size + 16) }
  }
})
$form.Add_MouseClick({
  param($sender, $e)
  for ($i = 0; $i -lt $shapes.Count; $i++) {
    $x, $y = Get-Corner $i
    if ($e.X -ge $x -and $e.X -lt $x + $size -and $e.Y -ge $y -and $e.Y -lt $y + $size) {
      $script:picked += $i
      Write-Log @{ event = 'picked'; shape = $shapes[$i] }
      $form.Invalidate()
    }
  }
})
$form.Add_Shown({
  # Where each shape is in a picture of the whole window.
  $origin = $form.PointToScreen([Drawing.Point]::Empty)
  $places = @{}
  for ($i = 0; $i -lt $shapes.Count; $i++) {
    $x, $y = Get-Corner $i
    $places[$shapes[$i]] = "$($origin.X - $form.Left + $x + $size / 2) $($origin.Y - $form.Top + $y + $size / 2)"
  }
  Write-Log @{ event = 'layout'; places = $places }
})

[void]$form.ShowDialog()
