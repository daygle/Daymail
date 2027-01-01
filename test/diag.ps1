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
  Write-Host "=== $label : listed=$([bool]($n -match 'Daymail')) : $(($n | Select-Object -Last 45) -join ' ; ')"
}
$cap='HKCU:\Software\Clients\Mail\Daymail\Capabilities'; $me='ms-settings:defaultapps?registeredAppUser=Daymail'; $classes='HKCU:\Software\Classes'
foreach($k in 'HKLM\Software\Classes\mailto','HKCU\Software\Classes\mailto','HKLM\Software\Classes\webcal','HKLM\Software\Classes\ChromeHTML','HKLM\Software\Clients\StartMenuInternet\Google Chrome\Capabilities') { Write-Host "--- $k"; cmd /c "reg query `"$k`" /s 2>&1" | Out-String | Write-Host }
Try-It 'chrome' 'ms-settings:defaultapps?registeredAppMachine=Google%20Chrome'
Try-It 'a-as-installed' $me
Set-ItemProperty "$cap\URLAssociations" mailto ChromeHTML; Try-It 'b-chrome-progid' $me
Set-ItemProperty "$cap\URLAssociations" mailto Daymail.mailto
Set-ItemProperty "$cap\URLAssociations" webcal Daymail.mailto; Try-It 'c-webcal-too' $me
Remove-ItemProperty "$cap\URLAssociations" webcal
Set-ItemProperty "$classes\Daymail.mailto" FriendlyTypeName 'Daymail URL'; New-Item "$classes\Daymail.mailto\Application" -Force | Out-Null; Set-ItemProperty "$classes\Daymail.mailto\Application" ApplicationName 'Daymail'; Try-It 'd-friendly' $me
New-Item "$classes\mailto" -Force | Out-Null; Set-Item "$classes\mailto" 'URL:MailTo Protocol'; Set-ItemProperty "$classes\mailto" 'URL Protocol' ''; Try-It 'e-mailto-class' $me
Remove-Item "$classes\Daymail.mailto\Application" -Recurse; Remove-ItemProperty "$classes\Daymail.mailto" FriendlyTypeName; Try-It 'f-mailto-class-only' $me
Try-It 'f-list'
