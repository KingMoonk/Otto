Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

# Activity log: one JSON object per line.
function Write-Log($entry) { if ($env:APP_LOG) { Add-Content -LiteralPath $env:APP_LOG -Value ($entry | ConvertTo-Json -Compress) } }
function Add-Control($type, $props, $parent = $form) {
  $c = New-Object "Windows.Forms.$type" -Property $props
  $parent.Controls.Add($c)
  $c
}

$form = New-Object Windows.Forms.Form -Property @{ Text = 'Team'; ClientSize = '360,320'; StartPosition = 'CenterScreen' }

$list = Add-Control ListBox @{ Left = 20; Top = 20; Width = 200; Height = 240; AccessibleName = 'Members' }
'Aiko Mori', 'Tomas Bergman', 'Lena Vogt', 'Tomas Berg', 'Omar Said', 'Ines Prado' | ForEach-Object { [void]$list.Items.Add($_) }
$remove = Add-Control Button @{ Text = 'Remove'; Left = 240; Top = 20; Width = 90; Enabled = $false }
$list.Add_SelectedIndexChanged({ $remove.Enabled = $list.SelectedIndex -ge 0 })
$remove.Add_Click({
  $who = $list.SelectedItem
  if ([Windows.Forms.MessageBox]::Show($form, "Remove $who from the team?", 'Remove member', 'YesNo') -eq 'Yes') {
    $list.Items.Remove($who)
    Write-Log @{ event = 'removed'; member = $who }
  }
})

[void]$form.ShowDialog()
