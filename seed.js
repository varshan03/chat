const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const dotenv = require('dotenv');
const fs = require('fs');
const path = require('path');

dotenv.config();

const DB_HOST = process.env.DB_HOST || 'localhost';
const DB_USER = process.env.DB_USER || 'root';
const DB_PASSWORD = process.env.DB_PASSWORD || 'root';
const DB_NAME = process.env.DB_NAME || 'chat_app_db';
const DB_PORT = parseInt(process.env.DB_PORT, 10) || 3306;

async function seedDatabase() {
  console.log('--- Initializing Chat App Database & Seed Data ---');
  let db;
  try {
    // 1. Connect directly to target database
    db = await mysql.createConnection({
      host: DB_HOST,
      user: DB_USER,
      password: DB_PASSWORD,
      database: DB_NAME,
      port: DB_PORT,
      multipleStatements: true
    });

    console.log(`[1/3] Connected to MySQL database "${DB_NAME}" at ${DB_HOST}:${DB_PORT}`);

    // 2. Read and run schema.sql to create tables if they do not exist
    const schemaPath = path.join(__dirname, 'schema.sql');
    if (fs.existsSync(schemaPath)) {
      const schemaSql = fs.readFileSync(schemaPath, 'utf8');
      await db.query(schemaSql);
      console.log('[2/3] Schema tables (users, conversations, messages, calls) verified.');
    }

    // 3. Demo Users
    // 1. chin / 123
    // 2. varshan / 123
    const demoPassword = '123';
    const saltRounds = 10;
    const passwordHash = await bcrypt.hash(demoPassword, saltRounds);

    const demoUsers = [
      {
        username: 'chin',
        display_name: 'Chin',
        about: 'Available | Building cool apps with Antigravity',
        avatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80'
      },
      {
        username: 'varshan',
        display_name: 'Varshan',
        about: 'Hey there! Real-time chat is active 🚀',
        avatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80'
      }
    ];

    for (const u of demoUsers) {
      const [existing] = await db.query('SELECT id, username FROM users WHERE username = ?', [u.username]);
      if (existing.length === 0) {
        await db.query(
          'INSERT INTO users (username, password_hash, display_name, about, avatar, is_online, last_seen) VALUES (?, ?, ?, ?, ?, FALSE, NOW())',
          [u.username, passwordHash, u.display_name, u.about, u.avatar]
        );
        console.log(`   + Created demo user: ${u.username} (password: ${demoPassword})`);
      } else {
        // Update password hash to ensure 123 always works
        await db.query('UPDATE users SET password_hash = ? WHERE username = ?', [passwordHash, u.username]);
        console.log(`   * User already exists, refreshed password for: ${u.username}`);
      }
    }

    // Check if conversation exists between chin and varshan, if not, create one with a welcome message
    const [chinRow] = await db.query('SELECT id FROM users WHERE username = "chin"');
    const [varshanRow] = await db.query('SELECT id FROM users WHERE username = "varshan"');

    if (chinRow.length > 0 && varshanRow.length > 0) {
      const chinId = chinRow[0].id;
      const varshanId = varshanRow[0].id;

      const user1 = Math.min(chinId, varshanId);
      const user2 = Math.max(chinId, varshanId);

      const [convo] = await db.query(
        'SELECT id FROM conversations WHERE user1_id = ? AND user2_id = ?',
        [user1, user2]
      );

      let convoId;
      if (convo.length === 0) {
        const [result] = await db.query(
          'INSERT INTO conversations (user1_id, user2_id) VALUES (?, ?)',
          [user1, user2]
        );
        convoId = result.insertId;
        console.log(`   + Created initial conversation between Chin and Varshan (ID: ${convoId})`);

        // Add a friendly greeting message
        await db.query(
          `INSERT INTO messages (conversation_id, sender_id, receiver_id, content, type, status, created_at)
           VALUES (?, ?, ?, ?, 'text', 'seen', NOW())`,
          [convoId, chinId, varshanId, "Hey Varshan! Welcome to our new real-time chat app! 🎉"]
        );
        await db.query(
          `INSERT INTO messages (conversation_id, sender_id, receiver_id, content, type, status, created_at)
           VALUES (?, ?, ?, ?, 'text', 'seen', NOW())`,
          [convoId, varshanId, chinId, "Hey Chin! Looks awesome! Everything is syncing in real-time. ⚡"]
        );
      }
    }

    console.log('[3/3] Seed completed successfully!');
    if (db) await db.end();
    process.exit(0);
  } catch (error) {
    console.error('Seed error:', error);
    if (db) await db.end();
    process.exit(1);
  }
}

seedDatabase();
