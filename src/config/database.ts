import 'dotenv/config';
import mysql from 'mysql2/promise';

export const db = mysql.createPool({
   host: process.env.MYSQLHOST|| process.env.DATABASE_HOST || '127.0.0.1',
  port: Number(process.env.MYSQLPORT) || Number(process.env.DATABASE_PORT) || 3306,
  user: process.env.MYSQLUSER || process.env.DATABASE_USER || 'root',
  password: process.env.MYSQLPASSWORD || process.env.DATABASE_PASSWORD || '',
  database: process.env.MYSQLDATABASE || process.env.DATABASE_NAME || 'hrms',
  waitForConnections: true,
  connectionLimit: 10,
});
