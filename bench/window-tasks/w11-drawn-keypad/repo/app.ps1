Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

# Activity log: one JSON object per line.
function Write-Log($entry) { if ($env:APP_LOG) { Add-Content -LiteralPath $env:APP_LOG -Value ($entry | ConvertTo-Json -Compress) } }
function Add-Control($type, $props, $parent = $form) {
  $c = New-Object "Windows.Forms.$type" -Property $props
  $parent.Controls.Add($c)
  $c
}

$form = New-Object Windows.Forms.Form -Property @{ Text = 'Door lock'; ClientSize = '360,460'; StartPosition = 'CenterScreen' }

$random = if ($env:APP_SEED) { New-Object Random ([int]$env:APP_SEED + 1100) } else { New-Object Random }
# The digits change places, so nobody can read the code off worn keys.
$keys = @(0..9 | ForEach-Object { "$_" } | Sort-Object { $random.Next() }) + 'C', 'OK'
$script:entered = ''
$font = New-Object Drawing.Font 'Segoe UI', 20

function Get-Key($i) { New-Object Drawing.Rectangle (30 + 105 * ($i % 3)), (90 + 88 * [Math]::Floor($i / 3)), 90, 75 }

$form.BackColor = 'White'
$form.Add_Paint({
  param($sender, $e)
  $centre = New-Object Drawing.StringFormat -Property @{ Alignment = 'Center'; LineAlignment = 'Center' }
  $e.Graphics.DrawString("Code: $script:entered", $font, [Drawing.Brushes]::Black, 30, 25)
  for ($i = 0; $i -lt $keys.Count; $i++) {
    $r = Get-Key $i
    $e.Graphics.FillRectangle([Drawing.Brushes]::LightSteelBlue, $r)
    $e.Graphics.DrawString($keys[$i], $font, [Drawing.Brushes]::Black, [Drawing.RectangleF]$r, $centre)
  }
})
$form.Add_MouseClick({
  param($sender, $e)
  for ($i = 0; $i -lt $keys.Count; $i++) {
    if (-not (Get-Key $i).Contains($e.Location)) { continue }
    switch ($keys[$i]) {
      'C' { $script:entered = '' }
      'OK' { Write-Log @{ event = 'tried'; code = $script:entered }; $script:entered = '' }
      default { $script:entered += $keys[$i] }
    }
    $form.Invalidate()
  }
})
$form.Add_Shown({
  # Where each key is in a picture of the whole window.
  $origin = $form.PointToScreen([Drawing.Point]::Empty)
  $places = @{}
  for ($i = 0; $i -lt $keys.Count; $i++) {
    $r = Get-Key $i
    $places[$keys[$i]] = "$($origin.X - $form.Left + $r.X + 45) $($origin.Y - $form.Top + $r.Y + 37)"
  }
  Write-Log @{ event = 'layout'; places = $places }
})

[void]$form.ShowDialog()
