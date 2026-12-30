const pool = require('../config/db');

// GET /api/calls
// Returns recent calls for the authenticated user
exports.getCalls = async (req, res) => {
  try {
    const currentUserId = req.user.id;

    const [rows] = await pool.query(
      `SELECT 
        c.id, c.caller_id, c.receiver_id, c.call_type, c.status, 
        c.started_at, c.ended_at, c.duration_seconds, c.created_at,
        u.id AS other_id, u.username AS other_username, 
        u.display_name AS other_display_name, u.avatar AS other_avatar,
        u.is_online AS other_is_online
      FROM calls c
      JOIN users u ON u.id = CASE 
        WHEN c.caller_id = ? THEN c.receiver_id 
        ELSE c.caller_id 
      END
      WHERE c.caller_id = ? OR c.receiver_id = ?
      ORDER BY c.created_at DESC
      LIMIT 100`,
      [currentUserId, currentUserId, currentUserId]
    );

    const formattedCalls = rows.map((row) => ({
      id: row.id,
      call_type: row.call_type,
      status: row.status,
      started_at: row.started_at,
      ended_at: row.ended_at,
      duration_seconds: row.duration_seconds || 0,
      created_at: row.created_at,
      is_outgoing: row.caller_id === currentUserId,
      other_user: {
        id: row.other_id,
        username: row.other_username,
        display_name: row.other_display_name,
        avatar: row.other_avatar,
        is_online: Boolean(row.other_is_online)
      }
    }));

    return res.status(200).json({ success: true, calls: formattedCalls });
  } catch (error) {
    console.error('getCalls error:', error);
    return res.status(500).json({ success: false, message: 'Failed to retrieve call history.' });
  }
};

// DELETE /api/calls/clear
// Clears all call logs involving the authenticated user
exports.clearCalls = async (req, res) => {
  try {
    const currentUserId = req.user.id;
    await pool.query('DELETE FROM calls WHERE caller_id = ? OR receiver_id = ?', [
      currentUserId,
      currentUserId
    ]);
    return res.status(200).json({ success: true, message: 'Call logs cleared.' });
  } catch (error) {
    console.error('clearCalls error:', error);
    return res.status(500).json({ success: false, message: 'Failed to clear call logs.' });
  }
};
