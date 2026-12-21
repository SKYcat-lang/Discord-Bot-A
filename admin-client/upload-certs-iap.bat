@echo off
cd /d "%~dp0"

if not exist "keys\server-bundle\ca.crt" (
    echo [오류] keys\server-bundle\ca.crt 파일이 없습니다. 먼저 node keygen.js 를 실행하세요.
    pause
    exit /b 1
)

where gcloud >nul 2>&1
if errorlevel 1 (
    echo [오류] Google Cloud SDK^(gcloud^)가 설치되어 있지 않습니다.
    pause
    exit /b 1
)

echo [1/2] IAP 터널을 통해 인증서 4개 파일을 discord-bot-seoul로 업로드합니다...
call gcloud compute ssh discord-bot-seoul --tunnel-through-iap --zone=asia-northeast3-a --project=keen-apogee-416409 --command="rm -rf /tmp/discord-bot-certs && mkdir -p /tmp/discord-bot-certs" --quiet
if errorlevel 1 (
    pause
    exit /b 1
)

call gcloud compute scp --tunnel-through-iap --zone=asia-northeast3-a --project=keen-apogee-416409 "keys\server-bundle\ca.crt" "keys\server-bundle\server.crt" "keys\server-bundle\server.key" "keys\server-bundle\admin_sign_public.pem" discord-bot-seoul:/tmp/discord-bot-certs/ --quiet
if errorlevel 1 (
    pause
    exit /b 1
)

echo [2/2] /opt/discord-bot-a/certs/ 에 배치하고 컨테이너를 재시작합니다...
call gcloud compute ssh discord-bot-seoul --tunnel-through-iap --zone=asia-northeast3-a --project=keen-apogee-416409 --command="sudo install -d -m 755 /opt/discord-bot-a/certs && sudo install -m 644 /tmp/discord-bot-certs/ca.crt /tmp/discord-bot-certs/server.crt /tmp/discord-bot-certs/server.key /tmp/discord-bot-certs/admin_sign_public.pem /opt/discord-bot-a/certs/ && rm -rf /tmp/discord-bot-certs && (cd /opt/discord-bot-a && sudo docker compose restart discord-bot-a 2>/dev/null || true)" --quiet
if errorlevel 1 (
    pause
    exit /b 1
)

echo [완료] 인증서 업로드 및 적용이 끝났습니다!
pause
