#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[오류] Node.js가 설치되어 있지 않습니다. Node.js 18 이상을 먼저 설치해주세요."
  exit 1
fi

if [ ! -f "keys/client.key" ]; then
  echo "[초기 설정] mTLS 및 Ed25519 키쌍이 없어 자동 생성합니다..."
  node keygen.js
  echo ""
  echo "[안내] keys/server-bundle/ 안의 4개 파일을 GCE 서버 ./certs/ 에 업로드한 뒤 봇을 재시작하세요."
fi

exec node app.js
