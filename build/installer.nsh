; 설치할 때 고른 언어를 남겨 두면, 프로그램을 처음 켤 때 그 언어로 시작한다
!macro customInstall
  WriteRegStr HKCU "Software\DuetComicReader" "InstallerLanguage" "$LANGUAGE"
!macroend
