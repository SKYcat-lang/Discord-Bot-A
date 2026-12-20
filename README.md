# 약식 판사 (`Discord-Bot-A`)
약식 재판과 추천 기능을 통한 서버 민간 관리자
- 사용자 평판 시스템을 통한 이용자의 민간 상벌 시스템
- 채팅 고정 / 해제 기능의 사회화
- 서울 리전 GCE(`discord-bot-seoul`) Docker + GitHub Actions(`ghcr.io`) 자동 배포
- Google Cloud IAP 터널(외부 오픈 포트 `0개`) + `mTLS TLS 1.3 + Ed25519` 이중 인증 마스터 관리 콘솔

## 개발 환경
- 1인 개발 [SKYcat-lang]
- Node.js (v22 컨테이너 / v20+ 호환) + JavaScript (ESM) + SQLite (`better-sqlite3`)

---

## 권장 운영 구조 (서울 GCE + Docker + IAP 터널)

```text
GitHub (main 병합)
  └─▶ GitHub Actions (.github/workflows/deploy.yml)
        └─▶ npm audit + 문법 검사 + Docker 빌드 → ghcr.io/skycat-lang/discord-bot-a:latest

서울 GCE VM (discord-bot-seoul, asia-northeast3-a, e2-medium)
  ├─ discord-bot-updater.timer (2분 주기 이미지 변경 감지 → 자동 컨테이너 교체)
  ├─ /opt/discord-bot-a/data/database.sqlite (코드와 분리된 영구 볼륨)
  ├─ /opt/discord-bot-a/certs/ (mTLS 서버 인증서 + Ed25519 공개키, 읽기 전용 마운트)
  └─ /opt/discord-bot-a/.env (Discord 토큰 환경변수)
        ▲
        │  Google Cloud IAP TCP 터널 (35.235.240.0/20 → tcp:3443, 외부 오픈 포트 0개)
        │  + mTLS (TLS 1.3) + Ed25519 전자서명
        ▼
내 PC 마스터 관리 앱 (admin-client/, 외부 npm 패키지 0개)
```

---

## 1. 내 PC 마스터 관리 앱 초기 설정 (`admin-client/`)

`admin-client/` 폴더는 **외부 npm 패키지·OpenSSL 설치 없이** Node.js 기본 내장 모듈만으로 동작합니다. (IAP 자동 터널을 쓰려면 PC에 Google Cloud SDK `gcloud` 설치 및 `gcloud auth login`이 필요합니다.)

### ① 비대칭키 생성 (내 PC에서 1회 실행)
```bash
node admin-client/keygen.js
```
- 기본 설정(`admin-client/admin.config.json`)이 서울 VM(`discord-bot-seoul`, `asia-northeast3-a`, 원격 포트 `3443`) + 로컬 IAP 터널(`127.0.0.1:13000`) 모드로 자동 생성됩니다.
- `admin-client/keys/ca.key`, `client.key`, `admin_sign_private.pem`은 **내 PC에만 보관**하세요.

### ② 원클릭 IAP 인증서 업로드
- **Windows**: `admin-client\upload-certs-iap.bat` 더블클릭
- **macOS / Linux**: `./admin-client/upload-certs-iap.sh`

`keys/server-bundle/` 안의 4개 파일(`ca.crt`, `server.crt`, `server.key`, `admin_sign_public.pem`)만 IAP 암호화 터널로 `/opt/discord-bot-a/certs/`에 안전하게 복사하고 컨테이너를 재시작합니다.

### ③ 마스터 관리 콘솔 실행
- **Windows**: `admin-client\start-admin.bat` 더블클릭
- **macOS / Linux**: `./admin-client/start-admin.sh` (또는 `npm run admin`)
- 실행하면 백그라운드로 Google Cloud IAP 터널을 자동 연결하고 `http://127.0.0.1:4000`에 대시보드를 엽니다. (콘솔 종료 시 IAP 터널 프로세스도 자동 정리됩니다.)

---

## 2. 로컬/수동 Docker 실행 및 기존 서버 참고

- **환경변수 템플릿**: [.env.example](.env.example)을 `.env`로 복사해 `DISCORD_TOKEN`과 `CLIENT_ID`를 채운 뒤 `docker compose up -d`로 실행할 수 있습니다.
- **비컨테이너(직접) 실행**: [Config.example.json](Config.example.json)을 참고해 `Config.json` 작성 후 `npm install && npm start`로 실행할 수 있습니다.
- **기존 서버에서 전환 시 주의**: `Config.json`과 `database.sqlite`는 Git 추적이 해제되어 `.gitignore`로 보호되므로, 기존 저장소 기반 서버에서는 반드시 두 파일을 백업한 뒤 `git fetch origin && git reset --hard origin/main` 후 복원하세요.