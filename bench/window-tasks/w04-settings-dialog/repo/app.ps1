Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

# Activity log: one JSON object per line.
function Write-Log($entry) { if ($env:APP_LOG) { Add-Content -LiteralPath $env:APP_LOG -Value ($entry | ConvertTo-Json -Compress) } }
function Add-Control($type, $props, $parent = $form) {
  $c = New-Object "Windows.Forms.$type" -Property $props
  $parent.Controls.Add($c)
  $c
}

$form = New-Object Windows.Forms.Form -Property @{ Text = 'Notebook'; ClientSize = '460,300'; StartPosition = 'CenterScreen' }

$text = Add-Control TextBox @{ Left = 10; Top = 50; Width = 440; Height = 200; Multiline = $true; Text = 'Shopping: flour, eggs, milk'; AccessibleName = 'Note' }
$settingsButton = Add-Control Button @{ Text = 'Settings...'; Left = 10; Top = 12; Width = 90 }
$status = Add-Control Label @{ Text = 'Automatic saving is off.'; Left = 10; Top = 265; Width = 430 }
$script:settings = @{ autosave = $false; minutes = 5; spellcheck = $true }

$settingsButton.Add_Click({
  $dialog = New-Object Windows.Forms.Form -Property @{ Text = 'Settings'; ClientSize = '320,200'; StartPosition = 'CenterParent'; FormBorderStyle = 'FixedDialog'; MaximizeBox = $false; MinimizeBox = $false }
  $spell = Add-Control CheckBox @{ Text = 'Check spelling'; Left = 20; Top = 20; Width = 250; Checked = $script:settings.spellcheck } $dialog
  $auto = Add-Control CheckBox @{ Text = 'Save automatically'; Left = 20; Top = 50; Width = 250; Checked = $script:settings.autosave } $dialog
  [void](Add-Control Label @{ Text = 'Minutes between saves'; Left = 20; Top = 88; Width = 150 } $dialog)
  $minutes = Add-Control TextBox @{ Left = 180; Top = 85; Width = 60; Text = "$($script:settings.minutes)"; AccessibleName = 'Minutes between saves'; Enabled = $auto.Checked } $dialog
  $auto.Add_CheckedChanged({ $minutes.Enabled = $auto.Checked })
  $ok = Add-Control Button @{ Text = 'OK'; Left = 120; Top = 150; Width = 80; DialogResult = 'OK' } $dialog
  $cancel = Add-Control Button @{ Text = 'Cancel'; Left = 210; Top = 150; Width = 80; DialogResult = 'Cancel' } $dialog
  if ($dialog.ShowDialog($form) -eq 'OK') {
    $script:settings = @{ autosave = $auto.Checked; minutes = [int]$minutes.Text; spellcheck = $spell.Checked }
    Write-Log (@{ event = 'settings' } + $script:settings)
    $status.Text = if ($auto.Checked) { "Saving every $($minutes.Text) minutes." } else { 'Automatic saving is off.' }
  }
  $dialog.Dispose()
})

[void]$form.ShowDialog()
