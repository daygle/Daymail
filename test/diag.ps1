# Temporary: find out when Windows lists Daymail under Default apps.
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
New-Item -ItemType Directory diag-out -Force | Out-Null
function Shot($n) { $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save("$PWD\diag-out\$n.png") }
function Names { 
  $root=[Windows.Automation.AutomationElement]::RootElement
  $win=$root.FindFirst('Children',(New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty,'Settings')))
  if(-not $win){ return @('no window') }
  $win.FindAll('Descendants',[Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name } | Where-Object { $_ } | Select-Object -Unique
}
function Try-It($label,$uri='ms-settings:defaultapps') {
  Get-Process SystemSettings -EA SilentlyContinue | Stop-Process -Force; Start-Sleep 1
  Start-Process $uri; Start-Sleep 9
  $n=@(Names); Shot $label
  Write-Host "=== $label : listed=$([bool]($n -match 'Daymail')) : $(($n | Select-Object -Last 22) -join ' ; ')"
}
$cap='HKCU:\Software\Clients\Mail\Daymail\Capabilities'; $prog='HKCU:\Software\Classes\Daymail.mailto'
Get-ItemProperty 'HKCU:\Software\RegisteredApplications','HKLM:\Software\RegisteredApplications' | Format-List | Out-String | Write-Host
reg query HKCU\Software\Clients\Mail\Daymail /s; reg query HKCU\Software\Classes\Daymail.mailto /s
Try-It 'v0-list'
Try-It 'v0-direct' 'ms-settings:defaultapps?registeredAppUser=Daymail'
Remove-ItemProperty $prog AppUserModelID; Try-It 'v1-no-aumid'
$exe="$env:LOCALAPPDATA\Programs\Daymail\Daymail.exe"
Set-ItemProperty $cap ApplicationIcon "$exe,0"; Try-It 'v2-plain-icon'
New-Item "$cap\FileAssociations" -Force | Out-Null; Set-ItemProperty "$cap\FileAssociations" .eml Daymail.mailto; Try-It 'v3-eml'
reg copy HKCU\Software\Clients\Mail\Daymail HKLM\Software\Clients\Mail\Daymail /s /f; reg copy HKCU\Software\Classes\Daymail.mailto HKLM\Software\Classes\Daymail.mailto /s /f
reg add HKLM\Software\RegisteredApplications /v Daymail /d 'Software\Clients\Mail\Daymail\Capabilities' /f; Try-It 'v4-hklm'
Try-It 'v4-direct' 'ms-settings:defaultapps?registeredAppMachine=Daymail'
