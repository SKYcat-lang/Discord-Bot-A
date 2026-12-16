@echo off
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
    echo [오류] Node.js가 설치되어 있지 않습니다. Node.js 18 이상을 먼저 설치해주세요.
    pause
    exit /b 1
)

if not exist "keys\client.key" (
    echo [초기 설정] mTLS 및 Ed25519 키쌍이 없어 자동 생성합니다...
    node keygen.js
    if errorlevel 1 (
        pause
        exit /b 1
    )
    echo.
    echo [안내] keys\server-bundle\ 안의 4개 파일을 GCE 서버 ./certs/ 에 먼저 업로드해주세요.
    echo        계속 진행하면 로컬 관리 UI를 시작합니다.
    pause
)

node app.js
pause
