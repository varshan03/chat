const fs = require('fs');
const path = require('path');
const pool = require('../config/db');

const RETENTION_DAYS = parseInt(process.env.CHAT_RETENTION_DAYS, 10) || 1;
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // Check every 1 hour

/**
 * Deletes chat messages, attached uploaded files, and call history older than RETENTION_DAYS (default 1 day).
 */
async function runDailyCleanup() {
  try {
    // 1. Find uploaded files from messages that are about to be deleted
    const [oldFiles] = await pool.query(
      `SELECT DISTINCT file_url
       FROM messages
       WHERE created_at < NOW() - INTERVAL ? DAY
         AND file_url IS NOT NULL
         AND file_url LIKE '/uploads/%'`,
      [RETENTION_DAYS]
    );

    // 2. Delete old messages
    const [msgResult] = await pool.query(
      `DELETE FROM messages WHERE created_at < NOW() - INTERVAL ? DAY`,
      [RETENTION_DAYS]
    );

    // 3. Delete old call history records
    const [callResult] = await pool.query(
      `DELETE FROM calls WHERE created_at < NOW() - INTERVAL ? DAY`,
      [RETENTION_DAYS]
    );

    // 4. Clean up orphaned uploaded files (skip any file still used as a user avatar)
    if (oldFiles.length > 0) {
      const [avatarRows] = await pool.query(
        `SELECT avatar FROM users WHERE avatar LIKE '/uploads/%'`
      );
      const protectedAvatars = new Set(avatarRows.map((r) => r.avatar));
      const uploadsDir = path.join(__dirname, '..', 'uploads');

      for (const row of oldFiles) {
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
 * Starts the automatic daily cleanup job (runs 5s after startup, then every hour).
 */
function startDailyCleanupScheduler() {
  setTimeout(() => {
    runDailyCleanup();
  }, 5000);

  return setInterval(() => {
    runDailyCleanup();
  }, CLEANUP_INTERVAL_MS);
}

module.exports = { runDailyCleanup, startDailyCleanupScheduler };
