import 'dotenv/config';
import mysql from 'mysql2/promise';

export const db = mysql.createPool({
  host: process.env.MYSQLHOST || process.env.DATABASE_HOST,
  port: Number(process.env.MYSQLPORT || process.env.DATABASE_PORT) || 3306,
  user: process.env.MYSQLUSER || process.env.DATABASE_USER,
  password: process.env.MYSQLPASSWORD ?? process.env.DATABASE_PASSWORD,
  database: process.env.MYSQLDATABASE || process.env.DATABASE_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  maxIdle: 10,
  idleTimeout: 60000,
  connectTimeout: 20000,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
});

// Prevent unhandled 'error' events on idle/dropped pool connections from crashing Node
const rawPool = (
  db as unknown as {
    pool?: {
      on: (event: string, cb: (...args: any[]) => void) => void;
    };
  }
).pool;
rawPool?.on('error', (err: Error) => {
  console.error('[MySQL Pool Error]', err?.message || err);
});
rawPool?.on('connection', (conn: { on: (event: string, cb: (err: Error) => void) => void }) => {
  conn.on('error', (err: Error) => {
    console.error('[MySQL Connection Error]', err?.message || err);
  });
});

