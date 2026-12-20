#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAFE_GCP_ID_RE = /^[a-zA-Z0-9._-]+$/;

function parseArgs(argv) {
    const opts = {
        openBrowser: true,
        enableIap: true,
        configPath: path.join(__dirname, 'admin.config.json'),
        localUiPortOverride: null,
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--no-open') {
            opts.openBrowser = false;
        } else if (arg === '--no-iap') {
            opts.enableIap = false;
        } else if (arg === '--config' && argv[i + 1]) {
            opts.configPath = path.resolve(argv[++i]);
        } else if (arg === '--port' && argv[i + 1]) {
            opts.localUiPortOverride = Number(argv[++i]);
        }
    }
    return opts;
}

function loadAdminConfig(configPath) {
    const defaults = {
        useIapTunnel: true,
        iapProject: 'keen-apogee-416409',
        iapZone: 'asia-northeast3-a',
        iapInstance: 'discord-bot-seoul',
        iapRemotePort: 3443,
        serverHost: '127.0.0.1',
        serverPort: 13000,
        localUiPort: 4000,
        keysDir: './keys',
    };
    if (!fs.existsSync(configPath)) {
        return defaults;
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        return {
            useIapTunnel: parsed.useIapTunnel !== undefined ? Boolean(parsed.useIapTunnel) : defaults.useIapTunnel,
            iapProject: String(parsed.iapProject || defaults.iapProject),
            iapZone: String(parsed.iapZone || defaults.iapZone),
            iapInstance: String(parsed.iapInstance || defaults.iapInstance),
            iapRemotePort: Number(parsed.iapRemotePort || defaults.iapRemotePort),
            serverHost: String(parsed.serverHost || defaults.serverHost),
            serverPort: Number(parsed.serverPort || defaults.serverPort),
            localUiPort: Number(parsed.localUiPort || defaults.localUiPort),
            keysDir: String(parsed.keysDir || defaults.keysDir),
        };
    } catch (error) {
        console.error('[Master Admin] 설정 파일 읽기 실패:', error.message);
        return defaults;
    }
}

function loadClientCredentials(keysDir) {
    const caPath = path.join(keysDir, 'ca.crt');
    const certPath = path.join(keysDir, 'client.crt');
    const keyPath = path.join(keysDir, 'client.key');
    const signKeyPath = path.join(keysDir, 'admin_sign_private.pem');

    const files = [caPath, certPath, keyPath, signKeyPath];
    const missing = files.filter((p) => !fs.existsSync(p));
    if (missing.length > 0) {
        return { ready: false, missing };
    }

    return {
        ready: true,
        ca: fs.readFileSync(caPath),
        cert: fs.readFileSync(certPath),
        key: fs.readFileSync(keyPath),
        signPrivateKey: crypto.createPrivateKey(fs.readFileSync(signKeyPath, 'utf8')),
    };
}

function buildSignHeaders({ method, pathWithQuery, rawBody, signPrivateKey }) {
    const timestamp = String(Date.now());
    const nonce = crypto.randomBytes(16).toString('hex');
    const bodyHash = crypto.createHash('sha256').update(rawBody).digest('hex');
    const canonical = `${method.toUpperCase()}\n${pathWithQuery}\n${timestamp}\n${nonce}\n${bodyHash}`;
    const signature = crypto.sign(null, Buffer.from(canonical, 'utf8'), signPrivateKey).toString('base64');

    return {
        'x-admin-timestamp': timestamp,
        'x-admin-nonce': nonce,
        'x-admin-signature': signature,
    };
}

function proxyToRemote({ host, port, creds, method, remotePath, rawBody }) {
    return new Promise((resolve, reject) => {
        const startTime = Date.now();
        const bodyBuf = rawBody && rawBody.length > 0 ? rawBody : Buffer.alloc(0);
        const signHeaders = buildSignHeaders({
            method,
            pathWithQuery: remotePath,
            rawBody: bodyBuf,
            signPrivateKey: creds.signPrivateKey,
        });

        const headers = {
            ...signHeaders,
            Accept: 'application/json',
        };
        if (bodyBuf.length > 0) {
            headers['Content-Type'] = 'application/json';
            headers['Content-Length'] = String(bodyBuf.length);
        }

        const req = https.request(
            {
                hostname: host,
                port,
                path: remotePath,
                method,
                headers,
                ca: creds.ca,
                cert: creds.cert,
                key: creds.key,
                minVersion: 'TLSv1.3',
                timeout: 8000,
            },
            (res) => {
                const chunks = [];
                res.on('data', (chunk) => chunks.push(chunk));
                res.on('end', () => {
                    const text = Buffer.concat(chunks).toString('utf8');
                    let data;
                    try {
                        data = JSON.parse(text);
                    } catch {
                        data = { raw: text };
                    }
                    resolve({
                        status: res.statusCode || 502,
                        latencyMs: Date.now() - startTime,
                        data,
                    });
                });
            }
        );

        req.on('timeout', () => {
            req.destroy(new Error('원격 서버 응답 시간 초과 (8초)'));
        });
        req.on('error', reject);
        if (bodyBuf.length > 0) {
            req.write(bodyBuf);
        }
        req.end();
    });
}

function probeTcpPort(host, port, timeoutMs = 400) {
    return new Promise((resolve) => {
        const socket = net.connect({ host, port });
        let settled = false;
        const done = (ok) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve(ok);
        };
        socket.setTimeout(timeoutMs);
        socket.once('connect', () => done(true));
        socket.once('timeout', () => done(false));
        socket.once('error', () => done(false));
    });
}

function readRawBody(req, maxBytes = 64 * 1024) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on('data', (chunk) => {
            total += chunk.length;
            if (total > maxBytes) {
                reject(new Error('요청 본문이 너무 큽니다.'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

function sendJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
}

function safeTokenMatch(actual, expected) {
    if (!actual || typeof actual !== 'string') return false;
    const a = Buffer.from(actual, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

function openBrowser(url) {
    if (process.platform === 'win32') {
        execFile('cmd', ['/c', 'start', '', url], () => {}).unref();
    } else if (process.platform === 'darwin') {
        execFile('open', [url], () => {}).unref();
    } else {
        execFile('xdg-open', [url], () => {}).unref();
    }
}

export function startLocalMasterApp(cliArgs = process.argv.slice(2)) {
    const opts = parseArgs(cliArgs);
    const configDir = path.dirname(opts.configPath);
    let currentCfg = loadAdminConfig(opts.configPath);
    if (Number.isInteger(opts.localUiPortOverride) && opts.localUiPortOverride >= 0) {
        currentCfg.localUiPort = opts.localUiPortOverride;
    }

    let iapChild = null;
    let iapPollTimer = null;
    let iapGeneration = 0;
    let iapStatus = {
        state: currentCfg.useIapTunnel && opts.enableIap ? 'starting' : 'disabled',
        detail: currentCfg.useIapTunnel && opts.enableIap ? 'IAP 터널 초기화 대기 중' : '직접 연결 모드',
    };

    const resolveKeysDir = () => (
        path.isAbsolute(currentCfg.keysDir)
            ? currentCfg.keysDir
            : path.resolve(configDir, currentCfg.keysDir)
    );

    const stopIapTunnel = () => {
        iapGeneration += 1;
        if (iapPollTimer) {
            clearTimeout(iapPollTimer);
            iapPollTimer = null;
        }
        if (iapChild) {
            const child = iapChild;
            iapChild = null;
            try {
                child.kill('SIGTERM');
            } catch {
                // ignore already-exited child
            }
        }
    };

    const startIapTunnelIfNeeded = async () => {
        stopIapTunnel();
        const myGen = iapGeneration;

        if (!currentCfg.useIapTunnel || !opts.enableIap) {
            iapStatus = { state: 'disabled', detail: '직접 연결 모드' };
            return;
        }

        if (
            !SAFE_GCP_ID_RE.test(currentCfg.iapProject)
            || !SAFE_GCP_ID_RE.test(currentCfg.iapZone)
            || !SAFE_GCP_ID_RE.test(currentCfg.iapInstance)
        ) {
            iapStatus = { state: 'error', detail: '유효하지 않은 IAP 프로젝트/존/인스턴스 이름입니다.' };
            return;
        }

        iapStatus = {
            state: 'starting',
            detail: `${currentCfg.iapInstance}:${currentCfg.iapRemotePort} -> 127.0.0.1:${currentCfg.serverPort} 연결 중...`,
        };

        const alreadyOpen = await probeTcpPort('127.0.0.1', currentCfg.serverPort, 400);
        if (myGen !== iapGeneration) return;

        if (alreadyOpen) {
            iapStatus = {
                state: 'external',
                detail: `기존 터널 포트(127.0.0.1:${currentCfg.serverPort}) 재사용 중`,
            };
            console.log(`🔗 [IAP] 기존 로컬 터널 포트 127.0.0.1:${currentCfg.serverPort}를 재사용합니다.`);
            return;
        }

        const gcloudBin = process.platform === 'win32' ? 'gcloud.cmd' : 'gcloud';
        const args = [
            'compute',
            'start-iap-tunnel',
            currentCfg.iapInstance,
            String(currentCfg.iapRemotePort),
            `--local-host-port=127.0.0.1:${currentCfg.serverPort}`,
            `--zone=${currentCfg.iapZone}`,
            `--project=${currentCfg.iapProject}`,
            '--quiet',
        ];

        console.log(`🔐 [IAP] 터널 시작: ${currentCfg.iapInstance} (${currentCfg.iapZone}) 포트 ${currentCfg.iapRemotePort} -> 127.0.0.1:${currentCfg.serverPort}`);

        let lastStderrLine = '';
        let child;
        try {
            child = spawn(gcloudBin, args, {
                stdio: ['ignore', 'ignore', 'pipe'],
                windowsHide: true,
                shell: process.platform === 'win32',
            });
        } catch (error) {
            iapStatus = { state: 'error', detail: `gcloud 실행 실패: ${error.message}` };
            return;
        }

        iapChild = child;

        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk) => {
            const lines = String(chunk).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
            if (lines.length > 0) {
                lastStderrLine = lines[lines.length - 1];
            }
        });

        child.on('error', (error) => {
            if (myGen !== iapGeneration) return;
            iapChild = null;
            if (iapPollTimer) {
                clearTimeout(iapPollTimer);
                iapPollTimer = null;
            }
            const msg = error.code === 'ENOENT'
                ? 'Google Cloud SDK(gcloud)가 설치되어 있지 않습니다.'
                : `gcloud 실행 오류: ${error.message}`;
            iapStatus = { state: 'error', detail: msg };
            console.error(`❌ [IAP] ${msg}`);
        });

        child.on('exit', (code) => {
            if (myGen !== iapGeneration) return;
            iapChild = null;
            if (iapPollTimer) {
                clearTimeout(iapPollTimer);
                iapPollTimer = null;
            }
            const detail = lastStderrLine || `gcloud 터널 프로세스 종료 (코드 ${code})`;
            iapStatus = { state: 'error', detail };
            console.error(`❌ [IAP] 터널 종료: ${detail}`);
        });

        let attempts = 0;
        const maxAttempts = 60;
        const checkReady = async () => {
            if (myGen !== iapGeneration || !iapChild) return;
            attempts += 1;
            const ok = await probeTcpPort('127.0.0.1', currentCfg.serverPort, 300);
            if (myGen !== iapGeneration || !iapChild) return;
            if (ok) {
                iapStatus = {
                    state: 'ready',
                    detail: `IAP 터널 연결됨 (127.0.0.1:${currentCfg.serverPort} → ${currentCfg.iapInstance}:${currentCfg.iapRemotePort})`,
                };
                console.log(`✅ [IAP] 터널 준비 완료: 127.0.0.1:${currentCfg.serverPort}`);
                return;
            }
            if (attempts >= maxAttempts) {
                iapStatus = {
                    state: 'error',
                    detail: lastStderrLine || 'IAP 터널 연결 시간 초과 (gcloud auth login 및 IAP 권한을 확인하세요)',
                };
                return;
            }
            iapPollTimer = setTimeout(checkReady, 500);
        };
        iapPollTimer = setTimeout(checkReady, 500);
    };

    const cleanup = () => {
        stopIapTunnel();
    };
    process.on('exit', cleanup);
    const onSignal = () => {
        cleanup();
        process.exit(0);
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);

    const csrfToken = crypto.randomBytes(32).toString('hex');
    const uiTemplate = fs.readFileSync(path.join(__dirname, 'ui.html'), 'utf8');

    const server = http.createServer(async (req, res) => {
        try {
            const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
            const pathname = urlObj.pathname;

            if (req.method === 'GET' && pathname === '/') {
                const html = uiTemplate.replace('__LOCAL_CSRF_TOKEN__', csrfToken);
                res.writeHead(200, {
                    'Content-Type': 'text/html; charset=utf-8',
                    'Cache-Control': 'no-store',
                    'X-Frame-Options': 'DENY',
                    'X-Content-Type-Options': 'nosniff',
                    'Content-Security-Policy': "default-src 'self' 'unsafe-inline' https://cdn.discordapp.com; img-src 'self' data: https://cdn.discordapp.com; connect-src 'self'",
                });
                res.end(html);
                return;
            }

            if (!pathname.startsWith('/local-api/')) {
                sendJson(res, 404, { error: 'Not found' });
                return;
            }

            if (!safeTokenMatch(req.headers['x-local-token'], csrfToken)) {
                sendJson(res, 403, { error: '유효하지 않은 로컬 CSRF 토큰입니다.' });
                return;
            }

            if (pathname === '/local-api/config' && req.method === 'GET') {
                const creds = loadClientCredentials(resolveKeysDir());
                sendJson(res, 200, {
                    useIapTunnel: currentCfg.useIapTunnel,
                    iapProject: currentCfg.iapProject,
                    iapZone: currentCfg.iapZone,
                    iapInstance: currentCfg.iapInstance,
                    iapRemotePort: currentCfg.iapRemotePort,
                    iapStatus,
                    serverHost: currentCfg.serverHost,
                    serverPort: currentCfg.serverPort,
                    localUiPort: currentCfg.localUiPort,
                    keysReady: creds.ready,
                    keysDir: resolveKeysDir(),
                });
                return;
            }

            if (pathname === '/local-api/config' && req.method === 'PUT') {
                const raw = await readRawBody(req);
                const body = JSON.parse(raw.toString('utf8') || '{}');
                const nextUseIap = body.useIapTunnel !== undefined ? Boolean(body.useIapTunnel) : currentCfg.useIapTunnel;
                const nextHost = nextUseIap ? '127.0.0.1' : String(body.serverHost || '').trim();
                const nextPort = Number(body.serverPort);
                const nextIapProject = String(body.iapProject ?? currentCfg.iapProject).trim();
                const nextIapZone = String(body.iapZone ?? currentCfg.iapZone).trim();
                const nextIapInstance = String(body.iapInstance ?? currentCfg.iapInstance).trim();
                const nextIapRemotePort = Number(body.iapRemotePort ?? currentCfg.iapRemotePort);

                if (!nextHost || nextHost.length > 255) {
                    sendJson(res, 400, { error: '유효한 서버 호스트/IP를 입력하세요.' });
                    return;
                }
                if (!Number.isInteger(nextPort) || nextPort < 1 || nextPort > 65535) {
                    sendJson(res, 400, { error: '포트는 1~65535 사이의 정수여야 합니다.' });
                    return;
                }
                if (nextUseIap) {
                    if (
                        !SAFE_GCP_ID_RE.test(nextIapProject)
                        || !SAFE_GCP_ID_RE.test(nextIapZone)
                        || !SAFE_GCP_ID_RE.test(nextIapInstance)
                    ) {
                        sendJson(res, 400, { error: '유효한 GCP 프로젝트 ID, 존, VM 이름을 입력하세요.' });
                        return;
                    }
                    if (!Number.isInteger(nextIapRemotePort) || nextIapRemotePort < 1 || nextIapRemotePort > 65535) {
                        sendJson(res, 400, { error: '원격 컨테이너 포트는 1~65535 사이의 정수여야 합니다.' });
                        return;
                    }
                }

                currentCfg = {
                    ...currentCfg,
                    useIapTunnel: nextUseIap,
                    iapProject: nextIapProject,
                    iapZone: nextIapZone,
                    iapInstance: nextIapInstance,
                    iapRemotePort: nextIapRemotePort,
                    serverHost: nextHost,
                    serverPort: nextPort,
                };
                fs.writeFileSync(opts.configPath, JSON.stringify(currentCfg, null, 2) + '\n', 'utf8');
                await startIapTunnelIfNeeded();
                sendJson(res, 200, {
                    ok: true,
                    useIapTunnel: currentCfg.useIapTunnel,
                    iapProject: currentCfg.iapProject,
                    iapZone: currentCfg.iapZone,
                    iapInstance: currentCfg.iapInstance,
                    iapRemotePort: currentCfg.iapRemotePort,
                    iapStatus,
                    serverHost: currentCfg.serverHost,
                    serverPort: currentCfg.serverPort,
                });
                return;
            }

            if (pathname === '/local-api/iap/restart' && req.method === 'POST') {
                await startIapTunnelIfNeeded();
                sendJson(res, 200, { ok: true, iapStatus });
                return;
            }

            if (pathname.startsWith('/local-api/bot')) {
                const creds = loadClientCredentials(resolveKeysDir());
                if (!creds.ready) {
                    sendJson(res, 503, {
                        error: '클라이언트 mTLS/Ed25519 키 파일이 없습니다. 먼저 node admin-client/keygen.js 를 실행하세요.',
                    });
                    return;
                }

                const remoteSubPath = pathname.slice('/local-api/bot'.length) || '/status';
                const remotePath = `/admin${remoteSubPath}${urlObj.search}`;
                const rawBody = await readRawBody(req);

                const result = await proxyToRemote({
                    host: currentCfg.serverHost,
                    port: currentCfg.serverPort,
                    creds,
                    method: req.method,
                    remotePath,
                    rawBody,
                });

                sendJson(res, result.status, {
                    ...result.data,
                    _meta: { latencyMs: result.latencyMs },
                });
                return;
            }

            sendJson(res, 404, { error: 'Not found' });
        } catch (error) {
            const msg = error?.code
                ? `원격 서버 연결 실패 (${error.code}): ${error.message}`
                : error?.message || 'Internal error';
            sendJson(res, 502, { error: msg });
        }
    });

    server.on('close', () => {
        cleanup();
        process.removeListener('exit', cleanup);
        process.removeListener('SIGINT', onSignal);
        process.removeListener('SIGTERM', onSignal);
    });

    server.listen(currentCfg.localUiPort, '127.0.0.1', () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : currentCfg.localUiPort;
        const url = `http://127.0.0.1:${port}`;
        const creds = loadClientCredentials(resolveKeysDir());
        console.log(`\n🛡️  Discord-Bot-A 마스터 관리 콘솔이 실행되었습니다: ${url}`);
        if (currentCfg.useIapTunnel && opts.enableIap) {
            console.log(`🎯 대상 GCE VM(IAP): ${currentCfg.iapInstance} (${currentCfg.iapZone}) 원격 포트 ${currentCfg.iapRemotePort}`);
            startIapTunnelIfNeeded();
        } else {
            console.log(`🎯 대상 서버(직접 연결): https://${currentCfg.serverHost}:${currentCfg.serverPort}`);
        }
        if (!creds.ready) {
            console.warn('⚠️  키 파일이 아직 생성되지 않았습니다. node admin-client/keygen.js 를 먼저 실행하세요.');
        }
        if (opts.openBrowser) {
            openBrowser(url);
        }
    });

    return { server, csrfToken, stopIapTunnel };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
    startLocalMasterApp();
}
