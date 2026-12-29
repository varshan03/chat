const fs = require('fs');
const path = require('path');
const pool = require('../config/db');

const RETENTION_DAYS = parseInt(process.env.CHAT_RETENTION_DAYS, 10) || 1;
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // Daily retention check every 1 hour
const EXPIRE_INTERVAL_MS = 30 * 1000; // Disappearing messages check every 30 seconds

/**
 * Ensures disappearing-message columns exist in MySQL (safe idempotent migration).
 */
async function ensureDisappearColumns() {
  const alterations = [
    'ALTER TABLE conversations ADD COLUMN disappear_minutes INT DEFAULT NULL',
    'ALTER TABLE messages ADD COLUMN expires_at DATETIME DEFAULT NULL',
    'ALTER TABLE messages ADD COLUMN is_edited BOOLEAN DEFAULT FALSE',
    "ALTER TABLE messages MODIFY COLUMN type ENUM('text', 'image', 'video', 'file', 'audio') DEFAULT 'text'",
    `CREATE TABLE IF NOT EXISTS message_reactions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      message_id INT NOT NULL,
      user_id INT NOT NULL,
      emoji VARCHAR(16) NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE KEY unique_user_msg_reaction (message_id, user_id),
      INDEX idx_reaction_message (message_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  ];

  for (const sql of alterations) {
    try {
      await pool.query(sql);
    } catch (err) {
      if (err.code !== 'ER_DUP_FIELDNAME') {
        console.error('[Migration] Column check warning:', err.code || err.message);
      }
    }
  }
}

/**
 * Deletes uploaded files that belonged to deleted/expired messages (preserving user avatars).
 */
async function cleanupUploadedFiles(fileRows) {
  if (!fileRows || fileRows.length === 0) return;

  const [avatarRows] = await pool.query(
    `SELECT avatar FROM users WHERE avatar LIKE '/uploads/%'`
  );
  const protectedAvatars = new Set(avatarRows.map((r) => r.avatar));
  const uploadsDir = path.join(__dirname, '..', 'uploads');

  for (const row of fileRows) {
    if (protectedAvatars.has(row.file_url)) continue;
    const fileName = path.basename(row.file_url);
    const filePath = path.join(uploadsDir, fileName);
    if (fs.existsSync(filePath)) {
      fs.unlink(filePath, (err) => {
        if (err) console.error('[Cleanup] Failed to remove file:', fileName, err.message);
      });
    }
  }
}

/**
 * Deletes disappearing messages whose expires_at timestamp has passed.
 */
async function runExpiredMessageCleanup() {
  try {
    const [expiredFiles] = await pool.query(
      `SELECT DISTINCT file_url
       FROM messages
       WHERE expires_at IS NOT NULL
         AND expires_at <= NOW()
         AND file_url IS NOT NULL
         AND file_url LIKE '/uploads/%'`
    );

    const [res] = await pool.query(
      `DELETE FROM messages WHERE expires_at IS NOT NULL AND expires_at <= NOW()`
    );

    if (res.affectedRows > 0) {
      await cleanupUploadedFiles(expiredFiles);
      console.log(`[Disappear] Removed ${res.affectedRows} expired disappearing message(s).`);
    }
  } catch (error) {
    if (error.code !== 'ER_BAD_FIELD_ERROR') {
      console.error('[Disappear] Cleanup error:', error.code || error.message);
    }
  }
}

/**
 * Deletes chat messages, attached uploaded files, and call history older than RETENTION_DAYS (default 1 day).
 */
async function runDailyCleanup() {
  try {
    const [oldFiles] = await pool.query(
      `SELECT DISTINCT file_url
       FROM messages
       WHERE created_at < NOW() - INTERVAL ? DAY
         AND file_url IS NOT NULL
         AND file_url LIKE '/uploads/%'`,
      [RETENTION_DAYS]
    );

    const [msgResult] = await pool.query(
      `DELETE FROM messages WHERE created_at < NOW() - INTERVAL ? DAY`,
      [RETENTION_DAYS]
    );

    const [callResult] = await pool.query(
      `DELETE FROM calls WHERE created_at < NOW() - INTERVAL ? DAY`,
      [RETENTION_DAYS]
    );

    await cleanupUploadedFiles(oldFiles);

    console.log(
      `[Cleanup] Removed ${msgResult.affectedRows} message(s) and ${callResult.affectedRows} call(s) older than ${RETENTION_DAYS} day(s).`
    );

    return {
      deletedMessages: msgResult.affectedRows,
      deletedCalls: callResult.affectedRows
    };
  } catch (error) {
    console.error('[Cleanup] Daily cleanup error:', error.code || error.message);
    return null;
  }
}

/**
 * Starts the automatic daily cleanup + disappearing message expiration schedulers.
 */
function startDailyCleanupScheduler() {
  ensureDisappearColumns().then(() => {
    runExpiredMessageCleanup();
    runDailyCleanup();
  });

  setInterval(() => {
    runExpiredMessageCleanup();
  }, EXPIRE_INTERVAL_MS);

  return setInterval(() => {
    runDailyCleanup();
  }, CLEANUP_INTERVAL_MS);
}

module.exports = {
  ensureDisappearColumns,
  runExpiredMessageCleanup,
  runDailyCleanup,
  startDailyCleanupScheduler
};
