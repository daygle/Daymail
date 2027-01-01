# Install Daymail with the real installer, check what Windows registers for email
# links and startup, open a link, and uninstall. Used by CI after "npm run dist:win". It removes
# Daymail at the end, so do not run it on a PC where you use Daymail.
$ErrorActionPreference = 'Stop'

function Get-DefaultValue($key) { (Get-Item $key).GetValue('') }

$setup = Get-Item 'release/Daymail-Setup-*.exe'
Start-Process $setup.FullName -ArgumentList '/S' -Wait

# Windows starts here to list an app under Default apps.
$capabilities = Get-ItemPropertyValue 'HKCU:\Software\RegisteredApplications' -Name Daymail
$progId = Get-ItemPropertyValue "HKCU:\$capabilities\URLAssociations" -Name mailto
$command = Get-DefaultValue "HKCU:\Software\Classes\$progId\shell\open\command"
if ($command -notmatch '^"(.+\\Daymail\.exe)" "%1"$') { throw "Unexpected command for email links: $command" }
$exe = $Matches[1]
if (-not (Test-Path $exe)) { throw "The command for email links names a file that does not exist: $exe" }
$type = Get-Item 'Registry::HKEY_CLASSES_ROOT\mailto' -ErrorAction SilentlyContinue
if (-not $type -or $type.GetValueNames() -notcontains 'URL Protocol') { throw 'Windows does not know email links, so it does not offer Daymail for them.' }
Write-Host "Email links: $progId runs $command"

# Settings compares this name with "Daymail" to tell if it is the default mail app.
Add-Type -Namespace Win32 -Name Shell -MemberDefinition @'
[DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
public static extern int AssocQueryString(int flags, int value, string assoc, string extra, System.Text.StringBuilder text, ref int size);
'@
$size = 260
$name = New-Object System.Text.StringBuilder $size
$result = [Win32.Shell]::AssocQueryString(0, 4, $progId, [NullString]::Value, $name, [ref]$size)
if ($result -ne 0 -or "$name" -ne 'Daymail') { throw "Windows calls the app '$name' ($result)." }

foreach ($folder in @('Desktop', 'Programs')) {
  $shortcut = Join-Path ([Environment]::GetFolderPath($folder)) 'Daymail.lnk'
  if (-not (Test-Path $shortcut)) { throw "There is no shortcut at $shortcut." }
}

# Daymail applies "Start Daymail When I Sign In to Windows" when it starts.
$data = Join-Path $env:APPDATA 'Daymail'
New-Item -ItemType Directory $data -Force | Out-Null
Set-Content (Join-Path $data 'settings.json') '{"startWithWindows":true}'

# The first link starts Daymail. The second one must reach the same copy.
function Get-MainProcess { @(Get-CimInstance Win32_Process -Filter "Name='Daymail.exe'" | Where-Object { $_.CommandLine -notmatch '--type=' }) }
Start-Process $exe -ArgumentList '"mailto:first@example.com?subject=One"'
Start-Sleep -Seconds 12
$first = Get-MainProcess
if ($first.Count -ne 1) { throw "Daymail did not start from an email link ($($first.Count) running)." }
Start-Process $exe -ArgumentList '"mailto:second@example.com?subject=Two"'
Start-Sleep -Seconds 5
$second = Get-MainProcess
if ($second.Count -ne 1 -or $second[0].ProcessId -ne $first[0].ProcessId) { throw 'A second email link did not reach the running copy.' }
Write-Host 'Email links open in one copy of Daymail.'
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$startup = (Get-Item $run).GetValue('Daymail')
if ("$startup" -notlike "*$exe*") { throw "Windows does not start Daymail at sign-in: '$startup'." }
Write-Host "Starts at sign-in: $startup"
Get-Process Daymail | Stop-Process -Force
Start-Sleep -Seconds 2

$uninstaller = Join-Path (Split-Path $exe) 'Uninstall Daymail.exe'
Start-Process $uninstaller -ArgumentList '/S' -Wait
for ($i = 0; $i -lt 30 -and (Test-Path $exe); $i++) { Start-Sleep -Seconds 1 }
if (Test-Path $exe) { throw 'The uninstaller did not remove Daymail.' }
Start-Sleep -Seconds 2
foreach ($key in @("HKCU:\Software\Classes\$progId", 'HKCU:\Software\Clients\Mail\Daymail')) {
  if (Test-Path $key) { throw "The uninstaller left $key behind." }
}
if ((Get-Item 'HKCU:\Software\RegisteredApplications').GetValue('Daymail')) { throw 'The uninstaller left Daymail in the list of default apps.' }
if ((Get-Item $run).GetValue('Daymail')) { throw 'The uninstaller left Daymail in the startup apps.' }
Write-Host 'The uninstaller removed the registration and the startup entry.'
