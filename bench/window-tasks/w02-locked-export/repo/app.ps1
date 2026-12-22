Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

# Activity log: one JSON object per line.
function Write-Log($entry) { if ($env:APP_LOG) { Add-Content -LiteralPath $env:APP_LOG -Value ($entry | ConvertTo-Json -Compress) } }
function Add-Control($type, $props, $parent = $form) {
  $c = New-Object "Windows.Forms.$type" -Property $props
  $parent.Controls.Add($c)
  $c
}

$form = New-Object Windows.Forms.Form -Property @{ Text = 'Monthly report'; ClientSize = '440,260'; StartPosition = 'CenterScreen' }

[void](Add-Control Label @{ Text = 'November: 412 orders, 18,204.50 in sales'; Left = 20; Top = 20; Width = 380 })
$pdf = Add-Control RadioButton @{ Text = 'PDF'; Left = 20; Top = 55; Width = 70; Checked = $true }
$csv = Add-Control RadioButton @{ Text = 'CSV'; Left = 100; Top = 55; Width = 70 }
$xml = Add-Control RadioButton @{ Text = 'XML'; Left = 180; Top = 55; Width = 70 }
$checked = Add-Control CheckBox @{ Text = 'I have checked the figures'; Left = 20; Top = 90; Width = 300 }
$export = Add-Control Button @{ Text = 'Export'; Left = 20; Top = 130; Width = 90; Enabled = $false }
$status = Add-Control Label @{ Text = 'Not exported yet.'; Left = 20; Top = 180; Width = 380 }

$checked.Add_CheckedChanged({ $export.Enabled = $checked.Checked })
$export.Add_Click({
  $format = if ($csv.Checked) { 'csv' } elseif ($xml.Checked) { 'xml' } else { 'pdf' }
  Write-Log @{ event = 'exported'; format = $format }
  $status.Text = "Exported as $($format.ToUpper())."
})

[void]$form.ShowDialog()
