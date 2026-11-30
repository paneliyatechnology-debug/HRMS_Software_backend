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
});

