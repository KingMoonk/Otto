Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

# Activity log: one JSON object per line.
function Write-Log($entry) { if ($env:APP_LOG) { Add-Content -LiteralPath $env:APP_LOG -Value ($entry | ConvertTo-Json -Compress) } }
function Add-Control($type, $props, $parent = $form) {
  $c = New-Object "Windows.Forms.$type" -Property $props
  $parent.Controls.Add($c)
  $c
}

$form = New-Object Windows.Forms.Form -Property @{ Text = 'Two-step sign-in'; ClientSize = '400,240'; StartPosition = 'CenterScreen' }

$random = if ($env:APP_SEED) { New-Object Random ([int]$env:APP_SEED + 500) } else { New-Object Random }
$script:code = ''
$request = Add-Control Button @{ Text = 'Request code'; Left = 20; Top = 20; Width = 110 }
$shown = Add-Control Label @{ Text = 'No code requested.'; Left = 150; Top = 25; Width = 230 }
[void](Add-Control Label @{ Text = 'Code'; Left = 20; Top = 78; Width = 50 })
$entry = Add-Control TextBox @{ Left = 80; Top = 75; Width = 120; AccessibleName = 'Code' }
$confirm = Add-Control Button @{ Text = 'Confirm'; Left = 210; Top = 74; Width = 90 }
$status = Add-Control Label @{ Text = ''; Left = 20; Top = 130; Width = 350 }
$timer = New-Object Windows.Forms.Timer -Property @{ Interval = 4000 }

$request.Add_Click({ $shown.Text = 'Sending...'; $request.Enabled = $false; $timer.Start() })
$timer.Add_Tick({
  $timer.Stop()
  $script:code = '{0:d6}' -f $random.Next(100000, 999999)
  $shown.Text = "Your code: $script:code"
  $request.Enabled = $true
  Write-Log @{ event = 'code'; code = $script:code }
})
$confirm.Add_Click({
  $right = $script:code -and $entry.Text.Trim() -eq $script:code
  Write-Log @{ event = 'confirmed'; entered = $entry.Text.Trim(); right = [bool]$right }
  $status.Text = if ($right) { 'Signed in.' } else { 'That code is not right.' }
})

[void]$form.ShowDialog()
