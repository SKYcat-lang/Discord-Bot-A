#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_IP = '35.197.101.175';

function parseArgs(argv) {
    const opts = {
        ips: [DEFAULT_IP],
        dns: [],
        port: 3000,
        outDir: path.join(__dirname, 'keys'),
        outExplicit: false,
        configPath: path.join(__dirname, 'admin.config.json'),
        writeConfig: true,
        force: false,
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--ip' && argv[i + 1]) {
            opts.ips = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
        } else if (arg === '--dns' && argv[i + 1]) {
            opts.dns = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
        } else if (arg === '--port' && argv[i + 1]) {
            opts.port = Number(argv[++i]);
        } else if (arg === '--out' && argv[i + 1]) {
            opts.outDir = path.resolve(argv[++i]);
            opts.outExplicit = true;
            opts.writeConfig = false;
        } else if (arg === '--config' && argv[i + 1]) {
            opts.configPath = path.resolve(argv[++i]);
            opts.writeConfig = true;
        } else if (arg === '--no-config') {
            opts.writeConfig = false;
        } else if (arg === '--force') {
            opts.force = true;
        } else if (arg === '--help' || arg === '-h') {
            console.log(`사용법: node admin-client/keygen.js [옵션]
  --ip <IP[,IP2]>    서버 공인/사설 IP (기본값: ${DEFAULT_IP})
  --dns <HOST,...>   추가 서버 도메인 SAN
  --port <PORT>      관리 서버 포트 (기본값: 3000)
  --out <DIR>        키 출력 디렉터리 (기본값: admin-client/keys)
  --force            기존 키 파일 덮어쓰기 허용`);
            process.exit(0);
        }
    }

    return opts;
}

// Minimal ASN.1 DER encoder for pure-Node X.509 v3 Ed25519 certificates
function derLen(n) {
    if (n < 128) return Buffer.from([n]);
    if (n < 256) return Buffer.from([0x81, n]);
    return Buffer.from([0x82, (n >> 8) & 0xff, n & 0xff]);
}

function derTag(tag, buf) {
    return Buffer.concat([Buffer.from([tag]), derLen(buf.length), buf]);
}

const derSeq = (...items) => derTag(0x30, Buffer.concat(items));
const derSet = (...items) => derTag(0x31, Buffer.concat(items));
const derCtx = (n, buf) => derTag(0xa0 + n, buf);
const derOctStr = (buf) => derTag(0x04, buf);
const derBitStr = (buf, unusedBits = 0) => derTag(0x03, Buffer.concat([Buffer.from([unusedBits]), buf]));
const derUtf8 = (str) => derTag(0x0c, Buffer.from(str, 'utf8'));
const derUtc = (str) => derTag(0x17, Buffer.from(str, 'ascii'));
const derBoolTrue = derTag(0x01, Buffer.from([0xff]));

function derInt(buf) {
    let b = Buffer.from(buf);
    while (b.length > 1 && b[0] === 0 && (b[1] & 0x80) === 0) {
        b = b.subarray(1);
    }
    if (b[0] & 0x80) {
        b = Buffer.concat([Buffer.from([0x00]), b]);
    }
    return derTag(0x02, b);
}

function derOid(parts) {
    const out = [40 * parts[0] + parts[1]];
    for (const val of parts.slice(2)) {
        let v = val;
        const bytes = [];
        do {
            bytes.unshift(v & 0x7f);
            v >>= 7;
        } while (v > 0);
        for (let i = 0; i < bytes.length - 1; i++) {
            bytes[i] |= 0x80;
        }
        out.push(...bytes);
    }
    return derTag(0x06, Buffer.from(out));
}

function encodeIpBytes(ip) {
    if (net.isIPv4(ip)) {
        return Buffer.from(ip.split('.').map(Number));
    }
    if (net.isIPv6(ip)) {
        const parts = ip.split('::');
        const head = parts[0] ? parts[0].split(':').filter(Boolean) : [];
        const tail = parts[1] ? parts[1].split(':').filter(Boolean) : [];
        const missing = 8 - (head.length + tail.length);
        const full = [...head, ...Array(Math.max(0, missing)).fill('0'), ...tail];
        const buf = Buffer.alloc(16);
        full.forEach((hex, idx) => buf.writeUInt16BE(parseInt(hex, 16), idx * 2));
        return buf;
    }
    throw new Error(`유효하지 않은 IP 주소입니다: ${ip}`);
}

const nameCN = (cn) => derSeq(derSet(derSeq(derOid([2, 5, 4, 3]), derUtf8(cn))));
const ED25519_ALG = derSeq(derOid([1, 3, 101, 112]));
const toPem = (label, der) =>
    `-----BEGIN ${label}-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;

function createEd25519Cert({
    subjectCN,
    issuerCN,
    publicKey,
    signerPrivateKey,
    isCA = false,
    sanIPs = [],
    sanDNS = [],
    ekuOids = [],
}) {
    const spki = publicKey.export({ type: 'spki', format: 'der' });
    const serial = crypto.randomBytes(16);
    serial[0] = (serial[0] & 0x7f) | 0x01;

    const extensions = [
        derSeq(derOid([2, 5, 29, 19]), derBoolTrue, derOctStr(isCA ? derSeq(derBoolTrue) : derSeq())),
        derSeq(
            derOid([2, 5, 29, 15]),
            derBoolTrue,
            derOctStr(derTag(0x03, Buffer.from(isCA ? [0x01, 0x06] : [0x07, 0x80])))
        ),
    ];

    if (ekuOids.length > 0) {
        extensions.push(derSeq(derOid([2, 5, 29, 37]), derOctStr(derSeq(...ekuOids.map(derOid)))));
    }

    if (sanIPs.length > 0 || sanDNS.length > 0) {
        const sans = [
            ...sanDNS.map((host) => derTag(0x82, Buffer.from(host, 'ascii'))),
            ...sanIPs.map((ip) => derTag(0x87, encodeIpBytes(ip))),
        ];
        extensions.push(derSeq(derOid([2, 5, 29, 17]), derOctStr(derSeq(...sans))));
    }

    const tbs = derSeq(
        derCtx(0, derInt(Buffer.from([2]))), // X.509 v3
        derInt(serial),
        ED25519_ALG,
        nameCN(issuerCN),
        derSeq(derUtc('250101000000Z'), derUtc('361231235959Z')),
        nameCN(subjectCN),
        spki,
        derCtx(3, derSeq(...extensions))
    );

    const sig = crypto.sign(null, tbs, signerPrivateKey);
    return toPem('CERTIFICATE', derSeq(tbs, ED25519_ALG, derBitStr(sig)));
}

function writeSecretFile(filePath, content) {
    fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
}

function main() {
    const opts = parseArgs(process.argv.slice(2));
    const serverBundleDir = path.join(opts.outDir, 'server-bundle');

    const keyCheckTargets = [
        path.join(opts.outDir, 'ca.key'),
        path.join(opts.outDir, 'client.key'),
        path.join(opts.outDir, 'admin_sign_private.pem'),
        path.join(serverBundleDir, 'server.key'),
    ];

    if (!opts.force && keyCheckTargets.some((p) => fs.existsSync(p))) {
        console.error(
            `[keygen] 이미 키 파일이 존재합니다 (${opts.outDir}). 새로 덮어쓰려면 --force 옵션을 추가하세요.`
        );
        process.exit(1);
    }

    const uniqueIPs = Array.from(new Set([...opts.ips, '127.0.0.1']));
    const uniqueDNS = Array.from(new Set([...opts.dns, 'localhost']));

    fs.mkdirSync(opts.outDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(serverBundleDir, { recursive: true, mode: 0o700 });

    const ca = crypto.generateKeyPairSync('ed25519');
    const srv = crypto.generateKeyPairSync('ed25519');
    const cli = crypto.generateKeyPairSync('ed25519');
    const sign = crypto.generateKeyPairSync('ed25519');

    const caCertPem = createEd25519Cert({
        subjectCN: 'DiscordBot-Admin-CA',
        issuerCN: 'DiscordBot-Admin-CA',
        publicKey: ca.publicKey,
        signerPrivateKey: ca.privateKey,
        isCA: true,
    });

    const srvCertPem = createEd25519Cert({
        subjectCN: 'DiscordBot-Admin-Server',
        issuerCN: 'DiscordBot-Admin-CA',
        publicKey: srv.publicKey,
        signerPrivateKey: ca.privateKey,
        isCA: false,
        sanIPs: uniqueIPs,
        sanDNS: uniqueDNS,
        ekuOids: [[1, 3, 6, 1, 5, 5, 7, 3, 1]], // serverAuth
    });

    const cliCertPem = createEd25519Cert({
        subjectCN: 'DiscordBot-MasterAdmin',
        issuerCN: 'DiscordBot-Admin-CA',
        publicKey: cli.publicKey,
        signerPrivateKey: ca.privateKey,
        isCA: false,
        ekuOids: [[1, 3, 6, 1, 5, 5, 7, 3, 2]], // clientAuth
    });

    const caKeyPem = ca.privateKey.export({ type: 'pkcs8', format: 'pem' });
    const srvKeyPem = srv.privateKey.export({ type: 'pkcs8', format: 'pem' });
    const cliKeyPem = cli.privateKey.export({ type: 'pkcs8', format: 'pem' });
    const signPrivPem = sign.privateKey.export({ type: 'pkcs8', format: 'pem' });
    const signPubPem = sign.publicKey.export({ type: 'spki', format: 'pem' });

    // 내 PC 전용 비밀키 및 mTLS 클라이언트 인증서
    fs.writeFileSync(path.join(opts.outDir, 'ca.crt'), caCertPem, 'utf8');
    writeSecretFile(path.join(opts.outDir, 'ca.key'), caKeyPem);
    fs.writeFileSync(path.join(opts.outDir, 'client.crt'), cliCertPem, 'utf8');
    writeSecretFile(path.join(opts.outDir, 'client.key'), cliKeyPem);
    writeSecretFile(path.join(opts.outDir, 'admin_sign_private.pem'), signPrivPem);

    // GCE 서버에 업로드할 번들 (개인키/CA키 미포함)
    fs.writeFileSync(path.join(serverBundleDir, 'ca.crt'), caCertPem, 'utf8');
    fs.writeFileSync(path.join(serverBundleDir, 'server.crt'), srvCertPem, 'utf8');
    writeSecretFile(path.join(serverBundleDir, 'server.key'), srvKeyPem);
    fs.writeFileSync(path.join(serverBundleDir, 'admin_sign_public.pem'), signPubPem, 'utf8');

    if (opts.writeConfig && !fs.existsSync(opts.configPath)) {
        const cfg = {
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
        fs.writeFileSync(opts.configPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    }

    console.log('\n✅ mTLS (TLS 1.3) + Ed25519 비대칭키 생성이 완료되었습니다!');
    console.log(`- 내 PC 보관용 키 디렉터리: ${opts.outDir}`);
    console.log(`  (주의: ca.key, client.key, admin_sign_private.pem 은 절대 외부에 공유하지 마세요)`);
    console.log(`- 서버 SAN IP: ${uniqueIPs.join(', ')}`);
    console.log(`\n📦 GCE 서버로 업로드할 4개 파일 위치: ${serverBundleDir}`);
    console.log('  1. ca.crt');
    console.log('  2. server.crt');
    console.log('  3. server.key');
    console.log('  4. admin_sign_public.pem');
    console.log('\n👉 원클릭 IAP 업로드 스크립트로 서울 GCE 서버(/opt/discord-bot-a/certs/)에 배포할 수 있습니다:');
    console.log('   - Windows: admin-client\\upload-certs-iap.bat');
    console.log('   - macOS/Linux: ./admin-client/upload-certs-iap.sh\n');
}

main();
