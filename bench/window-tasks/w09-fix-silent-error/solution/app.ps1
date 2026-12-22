Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

# Activity log: one JSON object per line.
function Write-Log($entry) { if ($env:APP_LOG) { Add-Content -LiteralPath $env:APP_LOG -Value ($entry | ConvertTo-Json -Compress) } }
function Add-Control($type, $props, $parent = $form) {
  $c = New-Object "Windows.Forms.$type" -Property $props
  $parent.Controls.Add($c)
  $c
}

$form = New-Object Windows.Forms.Form -Property @{ Text = 'Contacts'; ClientSize = '420,340'; StartPosition = 'CenterScreen' }

[void](Add-Control Label @{ Text = 'Name'; Left = 20; Top = 23; Width = 60 })
$name = Add-Control TextBox @{ Left = 90; Top = 20; Width = 200; AccessibleName = 'Name' }
[void](Add-Control Label @{ Text = 'Age'; Left = 20; Top = 58; Width = 60 })
$age = Add-Control TextBox @{ Left = 90; Top = 55; Width = 60; AccessibleName = 'Age' }
$add = Add-Control Button @{ Text = 'Add'; Left = 90; Top = 90; Width = 80 }
$message = Add-Control Label @{ Text = ''; Left = 20; Top = 125; Width = 380 }
$list = Add-Control ListBox @{ Left = 20; Top = 155; Width = 380; Height = 160; AccessibleName = 'Contacts' }

$add.Add_Click({
  $years = 0
  if (-not [int]::TryParse($age.Text, [ref]$years)) {
    $message.Text = 'Age must be a whole number'
    return
  }
  $message.Text = ''
  [void]$list.Items.Add("$($name.Text) ($years)")
  $name.Text = ''
  $age.Text = ''
})

[void]$form.ShowDialog()
