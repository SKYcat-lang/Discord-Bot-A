import crypto from 'node:crypto';

export function buildCanonicalPayload({ method, pathWithQuery, timestamp, nonce, rawBody }) {
    const bodyBuf = Buffer.isBuffer(rawBody)
        ? rawBody
        : Buffer.from(rawBody ?? '', 'utf8');
    const bodyHash = crypto.createHash('sha256').update(bodyBuf).digest('hex');
    return `${String(method).toUpperCase()}\n${String(pathWithQuery)}\n${String(timestamp)}\n${String(nonce)}\n${bodyHash}`;
}

export function signAdminRequest({ method, pathWithQuery, rawBody = Buffer.alloc(0), privateKeyPem }) {
    const timestamp = String(Date.now());
    const nonce = crypto.randomBytes(16).toString('hex');
    const canonical = buildCanonicalPayload({
        method,
        pathWithQuery,
        timestamp,
        nonce,
        rawBody,
    });

    const keyObj = typeof privateKeyPem === 'string' || Buffer.isBuffer(privateKeyPem)
        ? crypto.createPrivateKey(privateKeyPem)
        : privateKeyPem;

    const signature = crypto.sign(null, Buffer.from(canonical, 'utf8'), keyObj).toString('base64');

    return {
        'x-admin-timestamp': timestamp,
        'x-admin-nonce': nonce,
        'x-admin-signature': signature,
    };
}

export function createEd25519Verifier({
    publicKeyPem,
    maxSkewMs = 30_000,
    nonceTtlMs = 60_000,
}) {
    const publicKeyObj = typeof publicKeyPem === 'string' || Buffer.isBuffer(publicKeyPem)
        ? crypto.createPublicKey(publicKeyPem)
        : publicKeyPem;

    const seenNonces = new Map();

    function pruneExpired(now) {
        for (const [nonce, recordedAt] of seenNonces.entries()) {
            if (now - recordedAt > nonceTtlMs) {
                seenNonces.delete(nonce);
            }
        }
    }

    return function verifyRequest({ method, pathWithQuery, headers, rawBody }) {
        const timestampRaw = headers['x-admin-timestamp'];
        const nonceRaw = headers['x-admin-nonce'];
        const signatureRaw = headers['x-admin-signature'];

        if (!timestampRaw || !nonceRaw || !signatureRaw) {
            return { ok: false, status: 401, error: '서명 헤더가 누락되었습니다.' };
        }

        const timestamp = Number(timestampRaw);
        const now = Date.now();
        if (!Number.isSafeInteger(timestamp) || Math.abs(now - timestamp) > maxSkewMs) {
            return { ok: false, status: 401, error: '요청 타임스탬프가 만료되었거나 유효하지 않습니다.' };
        }

        const nonce = String(nonceRaw);
        if (nonce.length < 16 || nonce.length > 128) {
            return { ok: false, status: 401, error: '유효하지 않은 Nonce 형식입니다.' };
        }

        pruneExpired(now);
        if (seenNonces.has(nonce)) {
            return { ok: false, status: 401, error: '중복된 Nonce 요청(재전송 시도)이 차단되었습니다.' };
        }

        let sigBuf;
        try {
            sigBuf = Buffer.from(String(signatureRaw), 'base64');
        } catch {
            return { ok: false, status: 401, error: '서명 디코딩에 실패했습니다.' };
        }

        if (sigBuf.length !== 64) {
            return { ok: false, status: 401, error: '유효하지 않은 Ed25519 서명 길이입니다.' };
        }

        const canonical = buildCanonicalPayload({
            method,
            pathWithQuery,
            timestamp: timestampRaw,
            nonce,
            rawBody: rawBody ?? Buffer.alloc(0),
        });

        const verified = crypto.verify(
            null,
            Buffer.from(canonical, 'utf8'),
            publicKeyObj,
            sigBuf
        );

        if (!verified) {
            return { ok: false, status: 401, error: 'Ed25519 서명 검증에 실패했습니다.' };
        }

        if (seenNonces.size >= 10_000) {
            const oldestKey = seenNonces.keys().next().value;
            if (oldestKey !== undefined) seenNonces.delete(oldestKey);
        }
        seenNonces.set(nonce, now);

        return { ok: true };
    };
}
