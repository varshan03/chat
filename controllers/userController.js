const pool = require('../config/db');
const { isUserOnline } = require('../socket');

// GET /api/users
// Returns other users with last message preview and unread count
exports.getUsers = async (req, res) => {
  try {
    const currentUserId = req.user.id;

    // Get all users except current user
    const [users] = await pool.query(
      `SELECT id, username, display_name, avatar, about, is_online, last_seen, created_at
       FROM users
       WHERE id != ?
       ORDER BY is_online DESC, display_name ASC`,
      [currentUserId]
    );

    // Enrich each user with last message and unread count
    const enrichedUsers = await Promise.all(
      users.map(async (u) => {
        // Find conversation
        const u1 = Math.min(currentUserId, u.id);
        const u2 = Math.max(currentUserId, u.id);

        const [convoRows] = await pool.query(
          'SELECT id FROM conversations WHERE user1_id = ? AND user2_id = ?',
          [u1, u2]
        );

        let lastMessage = null;
        let unreadCount = 0;

        if (convoRows.length > 0) {
          const convoId = convoRows[0].id;

          // Get last message that isn't deleted for current user or expired
          const [msgRows] = await pool.query(
            `SELECT id, sender_id, receiver_id, content, type, file_url, status, deleted_for_everyone, created_at
             FROM messages
             WHERE conversation_id = ?
               AND NOT (sender_id = ? AND deleted_by_sender = TRUE)
               AND NOT (receiver_id = ? AND deleted_by_receiver = TRUE)
               AND (expires_at IS NULL OR expires_at > NOW())
             ORDER BY created_at DESC, id DESC
             LIMIT 1`,
            [convoId, currentUserId, currentUserId]
          );

          if (msgRows.length > 0) {
            const m = msgRows[0];
            lastMessage = {
              id: m.id,
              sender_id: m.sender_id,
              receiver_id: m.receiver_id,
              content: m.deleted_for_everyone ? '🚫 This message was deleted' : m.content,
              type: m.type,
              status: m.status,
              created_at: m.created_at,
              deleted_for_everyone: Boolean(m.deleted_for_everyone)
            };
          }

          // Count unread messages received by current user
          const [unreadRows] = await pool.query(
            `SELECT COUNT(*) as count
             FROM messages
             WHERE conversation_id = ?
               AND receiver_id = ?
               AND status != 'seen'
               AND deleted_by_receiver = FALSE
               AND deleted_for_everyone = FALSE`,
            [convoId, currentUserId]
          );

          unreadCount = unreadRows[0].count || 0;
        }

        return {
          ...u,
          is_online: isUserOnline(u.id),
          last_message: lastMessage,
          unread_count: unreadCount
        };
      })
    );

    // Sort users: latest message first, then alphabetical
    enrichedUsers.sort((a, b) => {
      const timeA = a.last_message ? new Date(a.last_message.created_at).getTime() : 0;
      const timeB = b.last_message ? new Date(b.last_message.created_at).getTime() : 0;
      if (timeA !== timeB) return timeB - timeA;
      return a.display_name.localeCompare(b.display_name);
    });

    return res.status(200).json({ success: true, users: enrichedUsers });
  } catch (error) {
    console.error('getUsers error:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch users.' });
  }
};

// PUT /api/profile
// Update user's profile: display_name, about, avatar
exports.updateProfile = async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const { display_name, about, avatar } = req.body;

    const updates = [];
    const params = [];

    if (display_name !== undefined) {
      if (!display_name.trim()) {
        return res.status(400).json({ success: false, message: 'Display name cannot be empty.' });
      }
      updates.push('display_name = ?');
      params.push(display_name.trim());
    }

    if (about !== undefined) {
      updates.push('about = ?');
      params.push(about.trim());
    }

    if (avatar !== undefined) {
      updates.push('avatar = ?');
      params.push(avatar.trim());
    }

    if (updates.length === 0) {
      return res.status(400).json({ success: false, message: 'No fields to update.' });
    }

    params.push(currentUserId);
    await pool.query(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`, params);

    const [rows] = await pool.query(
      'SELECT id, username, display_name, avatar, about, is_online, last_seen FROM users WHERE id = ?',
      [currentUserId]
    );

    return res.status(200).json({
      success: true,
      message: 'Profile updated successfully',
      user: rows[0]
    });
  } catch (error) {
    console.error('updateProfile error:', error);
    return res.status(500).json({ success: false, message: 'Failed to update profile.' });
  }
};
