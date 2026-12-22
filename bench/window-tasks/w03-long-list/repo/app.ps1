Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

# Activity log: one JSON object per line.
function Write-Log($entry) { if ($env:APP_LOG) { Add-Content -LiteralPath $env:APP_LOG -Value ($entry | ConvertTo-Json -Compress) } }
function Add-Control($type, $props, $parent = $form) {
  $c = New-Object "Windows.Forms.$type" -Property $props
  $parent.Controls.Add($c)
  $c
}

$form = New-Object Windows.Forms.Form -Property @{ Text = 'Invoices'; ClientSize = '520,400'; StartPosition = 'CenterScreen' }

$panel = Add-Control Panel @{ Left = 10; Top = 10; Width = 500; Height = 340; AutoScroll = $true; BorderStyle = 'FixedSingle' }
$status = Add-Control Label @{ Text = ''; Left = 10; Top = 365; Width = 480 }
$rows = @'
INV-1031;Baker Ltd;paid
INV-1032;Orchard Foods;unpaid
INV-1034;Novak Glass;paid
INV-1035;Pine & Sons;unpaid
INV-1037;Harbor Cafe;paid
INV-1038;Lindt Print;unpaid
INV-1040;Mason Tools;paid
INV-1041;Orchard Foods;unpaid
INV-1043;Quill Books;unpaid
INV-1044;Rivera Auto;unpaid
INV-1046;Baker Ltd;paid
INV-1047;Summit Bikes;unpaid
INV-1049;Tanaka Tea;unpaid
INV-1050;Umber Paint;paid
INV-1052;Vela Travel;unpaid
INV-1053;Harbor Cafe;paid
INV-1055;Winter Wool;unpaid
INV-1056;Pine & Sons;unpaid
INV-1058;York Signs;paid
INV-1059;Zeller Optik;unpaid
INV-1061;Mason Tools;unpaid
INV-1062;Novak Glass;unpaid
INV-1064;Quill Books;paid
INV-1065;Summit Bikes;unpaid
INV-1067;Tanaka Tea;paid
INV-1068;Rivera Auto;unpaid
'@ -split '\r?\n'

$top = 8
foreach ($row in $rows) {
  $number, $customer, $state = $row -split ';'
  [void](Add-Control Label @{ Text = "$number   $customer   $state"; Left = 10; Top = $top + 5; Width = 330; UseMnemonic = $false } $panel)
  $button = Add-Control Button @{ Text = 'Archive'; AccessibleName = "Archive $number"; Left = 360; Top = $top; Width = 90; Tag = $number } $panel
  $button.Add_Click({
    Write-Log @{ event = 'archived'; invoice = $this.Tag }
    $this.Enabled = $false
    $status.Text = "Archived $($this.Tag)."
  })
  $top += 34
}

[void]$form.ShowDialog()
