const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

dotenv.config();

const dbHost = (process.env.DB_HOST || 'brdiq82f23xiza23trif-mysql.services.clever-cloud.com').trim();
const dbUser = (process.env.DB_USER || 'uujrs6kw65qfkqif').trim();
const dbPassword = process.env.DB_PASSWORD !== undefined ? process.env.DB_PASSWORD : '34LhwMWRxuGTlrLy5Wz';
const dbName = (process.env.DB_NAME || 'brdiq82f23xiza23trif').trim();
const dbPort = parseInt(process.env.DB_PORT, 10) || 22210;

const pool = mysql.createPool({
  host: dbHost,
  user: dbUser,
  password: dbPassword,
  database: dbName,
  port: dbPort,
  waitForConnections: true,
  connectionLimit: parseInt(process.env.DB_CONNECTION_LIMIT, 10) || 5,
  queueLimit: 0,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
  connectTimeout: 10000,
  charset: 'utf8mb4'
});

// Test connection on startup
async function testConnection() {
  try {
    const connection = await pool.getConnection();
    console.log(`[Database] Connected to MySQL database "${dbName}" at ${dbHost}:${dbPort} successfully.`);
    connection.release();
  } catch (err) {
    console.error(`[Database] Error connecting to MySQL (${dbHost}:${dbPort}):`, err.code || err.message);
  }
}

testConnection();

module.exports = pool;
