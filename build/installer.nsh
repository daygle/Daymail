!macro customInstall
  DetailPrint "Registering Daymail as a mail app"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Daymail.mailto" "" "URL:Daymail MailTo Protocol"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Daymail.mailto" "URL Protocol" ""
  WriteRegStr SHELL_CONTEXT "Software\Classes\Daymail.mailto" "AppUserModelID" "studio.daymail.app"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Daymail.mailto\DefaultIcon" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}",0'
  WriteRegStr SHELL_CONTEXT "Software\Classes\Daymail.mailto\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr SHELL_CONTEXT "Software\Clients\Mail\Daymail" "" "Daymail"
  WriteRegStr SHELL_CONTEXT "Software\Clients\Mail\Daymail\DefaultIcon" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}",0'
  WriteRegStr SHELL_CONTEXT "Software\Clients\Mail\Daymail\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr SHELL_CONTEXT "Software\Clients\Mail\Daymail\Capabilities" "ApplicationName" "Daymail"
  WriteRegStr SHELL_CONTEXT "Software\Clients\Mail\Daymail\Capabilities" "ApplicationDescription" "Daymail mail and calendar"
  WriteRegStr SHELL_CONTEXT "Software\Clients\Mail\Daymail\Capabilities" "ApplicationIcon" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}",0'
  WriteRegStr SHELL_CONTEXT "Software\Clients\Mail\Daymail\Capabilities\StartMenu" "Mail" "Daymail"
  WriteRegStr SHELL_CONTEXT "Software\Clients\Mail\Daymail\Capabilities\URLAssociations" "mailto" "Daymail.mailto"
  WriteRegStr SHELL_CONTEXT "Software\RegisteredApplications" "Daymail" "Software\Clients\Mail\Daymail\Capabilities"
  ; Windows offers apps for email links only if it knows the link type. A new
  ; Windows without any mail app does not.
  ClearErrors
  ReadRegStr $0 HKCR "mailto" "URL Protocol"
  ${if} ${Errors}
    WriteRegStr SHELL_CONTEXT "Software\Classes\mailto" "" "URL:MailTo Protocol"
    WriteRegStr SHELL_CONTEXT "Software\Classes\mailto" "URL Protocol" ""
  ${endIf}
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  ; An update runs this too. It must keep the startup setting.
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Daymail"
  ${endIf}
  DeleteRegKey SHELL_CONTEXT "Software\Classes\Daymail.mailto"
  DeleteRegKey SHELL_CONTEXT "Software\Clients\Mail\Daymail"
  DeleteRegValue SHELL_CONTEXT "Software\RegisteredApplications" "Daymail"
  ; Daymail also registers itself for the current user when it starts.
  DeleteRegKey HKCU "Software\Classes\Daymail.mailto"
  DeleteRegKey HKCU "Software\Clients\Mail\Daymail"
  DeleteRegValue HKCU "Software\RegisteredApplications" "Daymail"
  ; Older versions also took over this key.
  ReadRegStr $0 HKCU "Software\Classes\mailto\shell\open\command" ""
  ${if} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
    DeleteRegKey HKCU "Software\Classes\mailto"
  ${endIf}
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
