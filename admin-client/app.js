#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
    const opts = {
        openBrowser: true,
        configPath: path.join(__dirname, 'admin.config.json'),
        localUiPortOverride: null,
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--no-open') {
            opts.openBrowser = false;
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
        serverHost: '35.197.101.175',
        serverPort: 3000,
        localUiPort: 4000,
        keysDir: './keys',
    };
    if (!fs.existsSync(configPath)) {
        return defaults;
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        return {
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

    const resolveKeysDir = () => (
        path.isAbsolute(currentCfg.keysDir)
            ? currentCfg.keysDir
            : path.resolve(configDir, currentCfg.keysDir)
    );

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
                const nextHost = String(body.serverHost || '').trim();
                const nextPort = Number(body.serverPort);
                if (!nextHost || nextHost.length > 255) {
                    sendJson(res, 400, { error: '유효한 서버 호스트/IP를 입력하세요.' });
                    return;
                }
                if (!Number.isInteger(nextPort) || nextPort < 1 || nextPort > 65535) {
                    sendJson(res, 400, { error: '포트는 1~65535 사이의 정수여야 합니다.' });
                    return;
                }
                currentCfg.serverHost = nextHost;
                currentCfg.serverPort = nextPort;
                fs.writeFileSync(opts.configPath, JSON.stringify(currentCfg, null, 2) + '\n', 'utf8');
                sendJson(res, 200, {
                    ok: true,
                    serverHost: currentCfg.serverHost,
                    serverPort: currentCfg.serverPort,
                });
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

    server.listen(currentCfg.localUiPort, '127.0.0.1', () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : currentCfg.localUiPort;
        const url = `http://127.0.0.1:${port}`;
        const creds = loadClientCredentials(resolveKeysDir());
        console.log(`\n🛡️  Discord-Bot-A 마스터 관리 콘솔이 실행되었습니다: ${url}`);
        console.log(`🎯 대상 GCE 서버: https://${currentCfg.serverHost}:${currentCfg.serverPort}`);
        if (!creds.ready) {
            console.warn('⚠️  키 파일이 아직 생성되지 않았습니다. node admin-client/keygen.js 를 먼저 실행하세요.');
        }
        if (opts.openBrowser) {
            openBrowser(url);
        }
    });

    return { server, csrfToken };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
    startLocalMasterApp();
}
