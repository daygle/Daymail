param($Uri='ms-settings:defaultapps?registeredAppUser=Daymail')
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

function Find($text) {
  $root=[Windows.Automation.AutomationElement]::RootElement
  $win=$root.FindFirst('Children',(New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty,'Settings')))
  @($win.FindAll('Descendants',[Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.Name -like $text })
}
function Press($text) {
  foreach($e in (Find $text)) {
    foreach($p in [Windows.Automation.InvokePattern]::Pattern,[Windows.Automation.SelectionItemPattern]::Pattern) {
      $o=$null; if($e.TryGetCurrentPattern($p,[ref]$o)) { if($o.Invoke){$o.Invoke()}else{$o.Select()}; Write-Host "pressed '$($e.Current.Name)' $($e.Current.ControlType.ProgrammaticName)"; Start-Sleep 3; return }
    }
  }
  Write-Host "nothing to press for '$text'"
}
Try-It 'direct' $Uri
Press 'MAILTO,*'; Shot 'pick'; Write-Host "dialog: $((Names) -join ' ; ')"
Press 'Daymail*'; Shot 'picked'
Press 'Set default*'; Shot 'set'; Write-Host "after: $(((Find 'MAILTO*') | ForEach-Object { $_.Current.Name }) -join ' ; ')"
Add-Type -Namespace Win32 -Name Shell2 -MemberDefinition '[DllImport("shlwapi.dll", CharSet = CharSet.Unicode)] public static extern int AssocQueryString(int flags, int value, string assoc, string extra, System.Text.StringBuilder text, ref int size);'
$size=260; $name=New-Object System.Text.StringBuilder $size
$r=[Win32.Shell2]::AssocQueryString(0x1000,4,'mailto',[NullString]::Value,$name,[ref]$size); Write-Host "Windows opens mailto with: '$name' ($r)"
reg query HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\mailto\UserChoice
Get-Process Daymail,SystemSettings -EA SilentlyContinue | Stop-Process -Force; Start-Sleep 2
Start-Process 'mailto:maya@example.com?subject=Hello'; Start-Sleep 12; Shot 'link'
Write-Host "Daymail runs after a click on an email link: $(@(Get-Process Daymail -EA SilentlyContinue).Count) processes"
