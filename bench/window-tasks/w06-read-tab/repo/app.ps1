Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

# Activity log: one JSON object per line.
function Write-Log($entry) { if ($env:APP_LOG) { Add-Content -LiteralPath $env:APP_LOG -Value ($entry | ConvertTo-Json -Compress) } }
function Add-Control($type, $props, $parent = $form) {
  $c = New-Object "Windows.Forms.$type" -Property $props
  $parent.Controls.Add($c)
  $c
}

$form = New-Object Windows.Forms.Form -Property @{ Text = 'System overview'; ClientSize = '460,300'; StartPosition = 'CenterScreen' }

$random = if ($env:APP_SEED) { New-Object Random ([int]$env:APP_SEED + 600) } else { New-Object Random }
$free = $random.Next(21, 480)
$tabs = Add-Control TabControl @{ Left = 10; Top = 10; Width = 440; Height = 280 }
function Add-Tab($title, $lines) {
  $page = New-Object Windows.Forms.TabPage $title
  $tabs.TabPages.Add($page)
  $top = 20
  foreach ($line in $lines) {
    [void](Add-Control Label @{ Text = $line; Left = 20; Top = $top; Width = 380 } $page)
    $top += 30
  }
}
Add-Tab 'General' @('Computer: workshop-pc', 'Running for 6 days')
Add-Tab 'Memory' @('Installed: 32 GB', 'Free: 11 GB')
Add-Tab 'Storage' @('Size: 512 GB', "Used: $(512 - $free) GB", "Free: $free GB")
$tabs.Add_SelectedIndexChanged({ if ($tabs.SelectedTab.Text -eq 'Storage') { Write-Log @{ event = 'storage'; free = $free } } })

[void]$form.ShowDialog()
