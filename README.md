# 약식 판사 (`Discord-Bot-A`)
약식 재판과 추천 기능을 통한 서버 민간 관리자
- 사용자 평판 시스템을 통한 이용자의 민간 상벌 시스템
- 채팅 고정 / 해제 기능의 사회화
- 내 PC 전용 마스터 관리 앱 (`mTLS TLS 1.3 + Ed25519` 비대칭키 이중 인증)

## 개발 환경
- 1인 개발 [SKYcat-lang]
- Node.js (v20+) + JavaScript (ESM) + SQLite (`better-sqlite3`)

---

## 기존 GCE 서버 업데이트 시 주의사항 (`Config.json` / `database.sqlite` 보존)
이번 패치부터 실운영 토큰과 DB 보존을 위해 `Config.json`과 `database.sqlite`의 Git 추적이 해제되었습니다. 기존 서버에서 업데이트할 때는 아래 순서로 1회 백업 후 반영하세요:

```bash
cp Config.json Config.json.bak && cp database.sqlite database.sqlite.bak
git fetch origin && git reset --hard origin/main
mv Config.json.bak Config.json && mv database.sqlite.bak database.sqlite
npm install
```

이 1회 전환을 마치고 나면 두 파일이 `.gitignore`에 의해 보호되므로, 이후 `git pull` 시에는 덮어쓰거나 삭제되지 않습니다.

---

## GCE 서버 설정 및 실행 방법

1. **패키지 설치**
   ```bash
   npm install
   ```
2. **설정 파일 준비 (`Config.json` 또는 환경변수)**
   `Config.example.json`을 참고해 `Config.json`을 작성합니다 (`Config.json`, `database.sqlite`, `certs/`는 `.gitignore`에 포함되어 커밋되지 않습니다).
   ```json
   {
       "prefix": "!",
       "TOKEN": "YOUR_DISCORD_BOT_TOKEN",
       "clientId": "934128483121131520",
       "ADMIN_ENABLED": true,
       "ADMIN_HOST": "0.0.0.0",
       "ADMIN_PORT": 3000,
       "ADMIN_CERTS_DIR": "./certs"
   }
   ```
3. **봇 실행**
   ```bash
   npm start
   ```
   > **참고**: `./certs/`에 키 파일이 아직 없더라도 Discord 봇 본체는 정상 실행되며, 관리 API 서버만 안전하게 건너뜁니다.

---

## 내 PC 마스터 관리 앱 (`admin-client/`) 설정 및 실행

`admin-client/` 폴더는 **외부 npm 패키지 및 OpenSSL 설치 없이** Node.js 기본 내장 모듈만으로 동작합니다. 내 PC로 `admin-client/` 폴더만 복사해 두어도 바로 사용할 수 있습니다.

### 1단계. 비대칭키 생성 (내 PC에서 1회 실행)
```bash
node admin-client/keygen.js
```
- 기본 대상 IP는 `35.197.101.175`(포트 `3000`)로 설정되어 있습니다. IP나 포트를 변경하려면 `--ip <IP> --port <PORT>` 옵션을 사용하세요.
- 생성된 `admin-client/keys/ca.key`, `client.key`, `admin_sign_private.pem`은 **내 PC에만 보관**하세요.

### 2단계. 공개키·서버 인증서 GCE 업로드
`admin-client/keys/server-bundle/` 안의 **4개 파일만** GCE 서버의 `Discord-Bot-A/certs/` 폴더로 업로드합니다:
- `ca.crt`
- `server.crt`
- `server.key`
- `admin_sign_public.pem`

업로드 후 GCE에서 봇을 재시작하면 `3000`번 포트가 **mTLS(TLS 1.3) + Ed25519 서명 검증** 모드로 보호됩니다. (기존 대칭키 `API_KEY`는 더 이상 사용되지 않으며, 인증서 없는 모든 외부 접근은 TLS 핸드셰이크 단계에서 즉시 차단됩니다.)

> **(선택) 포트 변경 및 방화벽 정리**: 스캐너 트래픽을 줄이려면 `ADMIN_PORT`를 비표준 포트(예: `34433`)로 바꾸고, GCE 방화벽(`apt-discordbot`)에서 `3000` 대신 해당 포트만(가능하다면 내 PC 공인 IP/대역으로 제한) 열어두면 더욱 안전합니다.

### 3단계. 마스터 관리 콘솔 실행 (내 PC)
- **Windows**: `admin-client/start-admin.bat` 더블클릭
- **macOS / Linux**: `./admin-client/start-admin.sh` (또는 `npm run admin`)
- 실행 시 내 PC 로컬(`http://127.0.0.1:4000`)에 대시보드가 열리며 봇 상태, 참여 서버, 진행 중인 약식 재판, 유저별 소셜 크레딧을 관리할 수 있습니다.