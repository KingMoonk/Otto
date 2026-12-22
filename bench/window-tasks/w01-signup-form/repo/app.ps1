Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

# Activity log: one JSON object per line.
function Write-Log($entry) { if ($env:APP_LOG) { Add-Content -LiteralPath $env:APP_LOG -Value ($entry | ConvertTo-Json -Compress) } }
function Add-Control($type, $props, $parent = $form) {
  $c = New-Object "Windows.Forms.$type" -Property $props
  $parent.Controls.Add($c)
  $c
}

$form = New-Object Windows.Forms.Form -Property @{ Text = 'Club sign-up'; ClientSize = '440,300'; StartPosition = 'CenterScreen' }

[void](Add-Control Label @{ Text = 'Full name'; Left = 20; Top = 23 })
$name = Add-Control TextBox @{ Left = 140; Top = 20; Width = 260; AccessibleName = 'Full name' }
[void](Add-Control Label @{ Text = 'Email'; Left = 20; Top = 58 })
$email = Add-Control TextBox @{ Left = 140; Top = 55; Width = 260; AccessibleName = 'Email'; Text = 'you@example.org' }
[void](Add-Control Label @{ Text = 'Country'; Left = 20; Top = 93 })
$country = Add-Control ComboBox @{ Left = 140; Top = 90; Width = 260; DropDownStyle = 'DropDownList'; AccessibleName = 'Country' }
'Austria', 'Belgium', 'Canada', 'Denmark', 'Estonia' | ForEach-Object { [void]$country.Items.Add($_) }
$monthly = Add-Control RadioButton @{ Text = 'Monthly plan'; Left = 140; Top = 125; Width = 110; Checked = $true }
$yearly = Add-Control RadioButton @{ Text = 'Yearly plan'; Left = 260; Top = 125; Width = 110 }
$news = Add-Control CheckBox @{ Text = 'Send me the newsletter'; Left = 140; Top = 155; Width = 260; Checked = $true }
$register = Add-Control Button @{ Text = 'Register'; Left = 140; Top = 195; Width = 90 }
$clear = Add-Control Button @{ Text = 'Clear'; Left = 240; Top = 195; Width = 90 }
$status = Add-Control Label @{ Text = ''; Left = 140; Top = 240; Width = 280 }

$clear.Add_Click({ $name.Text = ''; $email.Text = ''; $country.SelectedIndex = -1; $status.Text = '' })
$register.Add_Click({
  if (-not $name.Text -or -not $email.Text -or $country.SelectedIndex -lt 0) { $status.Text = 'Please fill in every field.'; return }
  $plan = if ($yearly.Checked) { 'yearly' } else { 'monthly' }
  Write-Log @{ event = 'registered'; name = $name.Text; email = $email.Text; country = $country.Text; plan = $plan; newsletter = $news.Checked }
  $status.Text = "Registered $($name.Text)."
})

[void]$form.ShowDialog()
