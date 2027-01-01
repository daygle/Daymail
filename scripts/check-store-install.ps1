# Install the unpacked x64 Store package, start it, and check what Windows registers.
# Used by CI after build-store-package.mjs. It turns on developer mode, because the
# package is not signed. Do not run it on your own PC unless you want that.
$ErrorActionPreference = 'Stop'

$manifest = Resolve-Path 'release/store/check/x64/AppxManifest.xml'
reg.exe add 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock' /v AllowDevelopmentWithoutDevLicense /t REG_DWORD /d 1 /f | Out-Null
Add-AppxPackage -Register $manifest

$package = Get-AppxPackage -Name $env:STORE_APP_NAME
if (-not $package) { throw 'Windows did not install the package.' }
Write-Host "Installed $($package.PackageFullName)"

$extensions = ($package | Get-AppxPackageManifest).Package.Applications.Application.Extensions.Extension
Write-Host "Extensions: $($extensions.Category -join ', ')"
foreach ($category in @('windows.protocol', 'windows.startupTask')) {
  if ($extensions.Category -notcontains $category) { throw "The manifest has no $category extension." }
}

# Windows writes the accepted link types of a package under this key.
$registered = Get-ItemProperty 'HKCU:\Software\RegisteredApplications'
$paths = @($registered.PSObject.Properties | Where-Object { "$($_.Value)" -like "*$($package.PackageFullName)*" } | ForEach-Object { $_.Value })
$mailto = $paths | ForEach-Object { Get-ItemProperty "HKCU:\$_\URLAssociations" -Name mailto -ErrorAction SilentlyContinue }
if (-not $mailto) { throw 'Windows did not register the package for mailto links.' }
Write-Host "mailto links: registered as $($mailto.mailto)"

Start-Process "shell:AppsFolder\$($package.PackageFamilyName)!Daymail"
Start-Sleep -Seconds 15
$running = @(Get-Process Daymail -ErrorAction SilentlyContinue)
if ($running.Count -lt 2) { throw 'Daymail did not stay open after it started from the package.' }
Write-Host "Daymail runs with $($running.Count) processes."

powershell -ExecutionPolicy Bypass -File test/diag.ps1 "ms-settings:defaultapps?registeredAUMID=$($package.PackageFamilyName)!Daymail" # TEMPORARY
Get-Process Daymail -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2
Remove-AppxPackage $package.PackageFullName
