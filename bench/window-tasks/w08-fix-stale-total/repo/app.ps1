Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

# Activity log: one JSON object per line.
function Write-Log($entry) { if ($env:APP_LOG) { Add-Content -LiteralPath $env:APP_LOG -Value ($entry | ConvertTo-Json -Compress) } }
function Add-Control($type, $props, $parent = $form) {
  $c = New-Object "Windows.Forms.$type" -Property $props
  $parent.Controls.Add($c)
  $c
}

$form = New-Object Windows.Forms.Form -Property @{ Text = 'Order form'; ClientSize = '420,280'; StartPosition = 'CenterScreen' }

$price = 12.5
[void](Add-Control Label @{ Text = 'Mug, 12.50 each'; Left = 20; Top = 20; Width = 200 })
[void](Add-Control Label @{ Text = 'Quantity'; Left = 20; Top = 58; Width = 90 })
$quantity = Add-Control TextBox @{ Left = 120; Top = 55; Width = 60; Text = '1'; AccessibleName = 'Quantity' }
$gift = Add-Control CheckBox @{ Text = 'Gift wrap (+3.00)'; Left = 120; Top = 90; Width = 200 }
$express = Add-Control CheckBox @{ Text = 'Express delivery (+8.00)'; Left = 120; Top = 120; Width = 220 }
$total = Add-Control Label @{ Text = ''; Left = 20; Top = 170; Width = 300 }

function Update-Total {
  $count = 0
  [void][int]::TryParse($quantity.Text, [ref]$count)
  $sum = $count * $price
  if ($gift.Checked) { $sum += 3 }
  if ($express.Checked) { $sum += 8 }
  $total.Text = 'Total: ' + $sum.ToString('0.00', [Globalization.CultureInfo]::InvariantCulture)
}

$quantity.Add_Validated({ $quantity.Text = $quantity.Text.Trim() })
$gift.Add_CheckedChanged({ Update-Total })
$express.Add_CheckedChanged({ Update-Total })
Update-Total

[void]$form.ShowDialog()
