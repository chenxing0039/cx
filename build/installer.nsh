!macro customInstall
  ; Force Windows Explorer to flush desktop shortcut icon cache immediately after installing new icon
  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend
