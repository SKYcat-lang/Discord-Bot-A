import Database from 'better-sqlite3';
import { loadConfig } from './config.js';

const { DB_PATH } = loadConfig();

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`CREATE TABLE IF NOT EXISTS users (
  user_id TEXT PRIMARY KEY,
  social_credit INTEGER DEFAULT 0
)`);

console.log('SQLite 데이터베이스에 연결됨.');

export default db;