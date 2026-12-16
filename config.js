import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseBool(value, defaultValue = true) {
    if (value === undefined || value === null || value === '') return defaultValue;
    if (typeof value === 'boolean') return value;
    const normalized = String(value).trim().toLowerCase();
    if (['false', '0', 'no', 'off'].includes(normalized)) return false;
    if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
    return defaultValue;
}

export function loadConfig() {
    const env = process.env;
    const configPath = env.CONFIG_PATH
        ? path.resolve(env.CONFIG_PATH)
        : path.join(__dirname, 'Config.json');

    let fileCfg = {};
    if (fs.existsSync(configPath)) {
        try {
            const raw = fs.readFileSync(configPath, 'utf8');
            fileCfg = JSON.parse(raw);
        } catch (error) {
            console.error('Config 파일 로딩 실패: ', error);
        }
    }

    const rawPort = env.ADMIN_PORT ?? fileCfg.ADMIN_PORT ?? env.API_PORT ?? fileCfg.API_PORT ?? 3000;
    const parsedPort = Number(rawPort);

    const certsDirRaw = env.ADMIN_CERTS_DIR ?? fileCfg.ADMIN_CERTS_DIR ?? './certs';
    const dbPathRaw = env.DB_PATH ?? fileCfg.DB_PATH ?? './database.sqlite';

    return {
        prefix: env.PREFIX ?? fileCfg.prefix ?? '!',
        TOKEN: env.DISCORD_TOKEN ?? env.TOKEN ?? fileCfg.TOKEN ?? '',
        clientId: env.CLIENT_ID ?? fileCfg.clientId ?? '',
        DB_PATH: path.isAbsolute(dbPathRaw) ? dbPathRaw : path.resolve(__dirname, dbPathRaw),
        ADMIN_ENABLED: parseBool(env.ADMIN_ENABLED ?? fileCfg.ADMIN_ENABLED, true),
        ADMIN_HOST: env.ADMIN_HOST ?? fileCfg.ADMIN_HOST ?? '0.0.0.0',
        ADMIN_PORT: Number.isInteger(parsedPort) && parsedPort >= 0 ? parsedPort : 3000,
        ADMIN_CERTS_DIR: path.isAbsolute(certsDirRaw)
            ? certsDirRaw
            : path.resolve(__dirname, certsDirRaw),
    };
}

export default loadConfig;
