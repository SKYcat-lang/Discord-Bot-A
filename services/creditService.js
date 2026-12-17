import db from '../database.js';

const stmtListUsers = db.prepare(
    'SELECT user_id, social_credit FROM users ORDER BY social_credit DESC, user_id ASC'
);
const stmtGetCredit = db.prepare(
    'SELECT social_credit FROM users WHERE user_id = ?'
);
const stmtInsertDefault = db.prepare(
    'INSERT OR IGNORE INTO users (user_id, social_credit) VALUES (?, 0)'
);
const stmtSetCredit = db.prepare(`
    INSERT INTO users (user_id, social_credit) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET social_credit = excluded.social_credit
`);
const stmtAdjustCredit = db.prepare(`
    INSERT INTO users (user_id, social_credit) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET social_credit = social_credit + ?
`);
const stmtDeleteUser = db.prepare(
    'DELETE FROM users WHERE user_id = ?'
);

function normalizeUserId(userId) {
    const id = String(userId ?? '').trim();
    if (!id || id.length > 64) {
        throw new Error('유효하지 않은 사용자 ID입니다.');
    }
    return id;
}

function assertSafeInteger(value, label) {
    const num = Number(value);
    if (!Number.isInteger(num) || !Number.isSafeInteger(num)) {
        throw new Error(`${label} 값은 정수여야 합니다.`);
    }
    return num;
}

const getOrCreateTx = db.transaction((id) => {
    stmtInsertDefault.run(id);
    const row = stmtGetCredit.get(id);
    return row ? Number(row.social_credit) : 0;
});

const adjustTx = db.transaction((id, delta) => {
    stmtAdjustCredit.run(id, delta, delta);
    const row = stmtGetCredit.get(id);
    return {
        user_id: id,
        social_credit: row ? Number(row.social_credit) : delta,
    };
});

export function listUsers() {
    return stmtListUsers.all().map((row) => ({
        user_id: String(row.user_id),
        social_credit: Number(row.social_credit),
    }));
}

export function getCredit(userId) {
    const id = normalizeUserId(userId);
    const row = stmtGetCredit.get(id);
    return row ? Number(row.social_credit) : null;
}

export function getOrCreateCredit(userId) {
    const id = normalizeUserId(userId);
    return getOrCreateTx(id);
}

export function setCredit(userId, socialCredit) {
    const id = normalizeUserId(userId);
    const score = assertSafeInteger(socialCredit, 'social_credit');
    stmtSetCredit.run(id, score);
    return { user_id: id, social_credit: score };
}

export function adjustCredit(userId, delta) {
    const id = normalizeUserId(userId);
    const amount = assertSafeInteger(delta, 'amount');
    return adjustTx(id, amount);
}

export function deleteUser(userId) {
    const id = normalizeUserId(userId);
    const info = stmtDeleteUser.run(id);
    return { deleted: info.changes > 0 };
}
