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
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Daymail"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\Daymail.mailto"
  DeleteRegKey SHELL_CONTEXT "Software\Clients\Mail\Daymail"
  DeleteRegValue SHELL_CONTEXT "Software\RegisteredApplications" "Daymail"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
