import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import express from 'express';
import {
    listUsers,
    getCredit,
    setCredit,
    adjustCredit,
    deleteUser,
} from './services/creditService.js';
import { createEd25519Verifier } from './security/ed25519Auth.js';

function formatDiscordProfile(user) {
    if (!user) return null;
    return {
        username: user.username ?? null,
        globalName: user.globalName ?? null,
        avatarUrl: typeof user.displayAvatarURL === 'function'
            ? user.displayAvatarURL({ size: 128 })
            : null,
    };
}

async function resolveProfile(client, userId, { fetchRemote = false } = {}) {
    if (!client?.users) return null;
    const cached = client.users.cache?.get?.(userId);
    if (cached) return formatDiscordProfile(cached);
    if (!fetchRemote || typeof client.users.fetch !== 'function') return null;

    try {
        const fetched = await client.users.fetch(userId);
        return formatDiscordProfile(fetched);
    } catch {
        return null;
    }
}

export function createAdminApp({ publicKeyPem, client = null, getActiveTrials = () => [] }) {
    const app = express();
    const verifySignature = createEd25519Verifier({ publicKeyPem });

    app.disable('x-powered-by');
    app.use(
        express.json({
            limit: '64kb',
            verify: (req, _res, buf) => {
                req.rawBody = buf;
            },
        })
    );

    app.use((req, res, next) => {
        if (!req.socket?.authorized) {
            return res.status(401).json({ error: 'mTLS 클라이언트 인증서가 검증되지 않았습니다.' });
        }

        const result = verifySignature({
            method: req.method,
            pathWithQuery: req.originalUrl,
            headers: req.headers,
            rawBody: req.rawBody ?? Buffer.alloc(0),
        });

        if (!result.ok) {
            return res.status(result.status).json({ error: result.error });
        }

        return next();
    });

    app.get('/admin/status', (_req, res) => {
        const guilds = client?.guilds?.cache
            ? Array.from(client.guilds.cache.values()).map((g) => ({
                id: g.id,
                name: g.name,
                memberCount: g.memberCount ?? null,
            }))
            : [];

        const activeTrials = typeof getActiveTrials === 'function' ? getActiveTrials() : [];

        res.json({
            ok: true,
            bot: {
                ready: Boolean(client?.isReady?.()),
                tag: client?.user?.tag ?? null,
                userId: client?.user?.id ?? null,
                ping: Number.isFinite(client?.ws?.ping) ? client.ws.ping : null,
                uptimeMs: client?.uptime ?? 0,
                guilds,
            },
            totalUsers: listUsers().length,
            activeTrials,
            nodeVersion: process.version,
            serverTime: Date.now(),
        });
    });

    app.get('/admin/users', async (req, res) => {
        try {
            const rows = listUsers();
            const fetchMissing = req.query.fetchMissing === '1' || req.query.fetchMissing === 'true';
            let remainingFetchBudget = fetchMissing ? 25 : 0;

            const users = [];
            for (const row of rows) {
                let profile = await resolveProfile(client, row.user_id, { fetchRemote: false });
                if (!profile && remainingFetchBudget > 0) {
                    remainingFetchBudget -= 1;
                    profile = await resolveProfile(client, row.user_id, { fetchRemote: true });
                }
                users.push({
                    user_id: row.user_id,
                    social_credit: row.social_credit,
                    profile,
                });
            }

            res.json({ users });
        } catch (error) {
            console.error('[Admin API] 유저 목록 조회 실패:', error.message);
            res.status(500).json({ error: 'Internal server error' });
        }
    });

    app.get('/admin/users/:userId', async (req, res) => {
        try {
            const { userId } = req.params;
            const socialCredit = getCredit(userId);
            if (socialCredit === null) {
                return res.status(404).json({ error: '해당 사용자를 찾을 수 없습니다.' });
            }
            const profile = await resolveProfile(client, userId, { fetchRemote: true });
            return res.json({
                user_id: userId,
                social_credit: socialCredit,
                profile,
            });
        } catch (error) {
            return res.status(400).json({ error: error.message });
        }
    });

    app.put('/admin/users/:userId', (req, res) => {
        try {
            const { userId } = req.params;
            const updated = setCredit(userId, req.body?.social_credit);
            return res.json(updated);
        } catch (error) {
            return res.status(400).json({ error: error.message });
        }
    });

    app.post('/admin/users/:userId/adjust', (req, res) => {
        try {
            const { userId } = req.params;
            const updated = adjustCredit(userId, req.body?.amount);
            return res.json(updated);
        } catch (error) {
            return res.status(400).json({ error: error.message });
        }
    });

    app.delete('/admin/users/:userId', (req, res) => {
        try {
            const { userId } = req.params;
            const result = deleteUser(userId);
            return res.json({ ok: true, deleted: result.deleted });
        } catch (error) {
            return res.status(400).json({ error: error.message });
        }
    });

    app.use((err, _req, res, _next) => {
        if (err?.type === 'entity.parse.failed') {
            return res.status(400).json({ error: '유효하지 않은 JSON 본문입니다.' });
        }
        console.error('[Admin API] 처리되지 않은 오류:', err?.message || err);
        return res.status(500).json({ error: 'Internal server error' });
    });

    return app;
}

export function startAdminServer({ config, client = null, getActiveTrials = () => [] }) {
    if (!config.ADMIN_ENABLED) {
        console.log('[Admin API] ADMIN_ENABLED=false 설정으로 관리 서버를 시작하지 않습니다.');
        return null;
    }

    const certsDir = config.ADMIN_CERTS_DIR;
    const caPath = path.join(certsDir, 'ca.crt');
    const certPath = path.join(certsDir, 'server.crt');
    const keyPath = path.join(certsDir, 'server.key');
    const pubKeyPath = path.join(certsDir, 'admin_sign_public.pem');

    const requiredFiles = [caPath, certPath, keyPath, pubKeyPath];
    const missing = requiredFiles.filter((p) => !fs.existsSync(p));
    if (missing.length > 0) {
        console.warn(
            `[Admin API] ${certsDir} 내 mTLS/Ed25519 공개키 파일이 없어 관리 서버를 건너뜁니다. node admin-client/keygen.js 로 생성하세요.`
        );
        return null;
    }

    const ca = fs.readFileSync(caPath);
    const cert = fs.readFileSync(certPath);
    const key = fs.readFileSync(keyPath);
    const publicKeyPem = fs.readFileSync(pubKeyPath, 'utf8');

    const app = createAdminApp({ publicKeyPem, client, getActiveTrials });

    const server = https.createServer(
        {
            key,
            cert,
            ca,
            requestCert: true,
            rejectUnauthorized: true,
            minVersion: 'TLSv1.3',
        },
        app
    );

    server.listen(config.ADMIN_PORT, config.ADMIN_HOST, () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : config.ADMIN_PORT;
        console.log(
            `[Admin API] mTLS(TLS 1.3) + Ed25519 보안 관리 서버가 ${config.ADMIN_HOST}:${port} 에서 실행 중입니다.`
        );
    });

    return { server, app };
}

export default startAdminServer;