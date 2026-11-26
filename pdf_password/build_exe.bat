@echo off
REM Build standalone exe (internet needed only for build)
cd /d "%~dp0"

python -m pip install pypdf cryptography pyinstaller
if errorlevel 1 goto fail

python -m PyInstaller --onefile --windowed --name PDFPassword pdf_password.py
if errorlevel 1 goto fail

echo.
echo Done: dist\PDFPassword.exe
pause
exit /b 0

:fail
echo.
echo Build failed. Check that Python is installed and added to PATH.
pause
exit /b 1
