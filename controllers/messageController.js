const pool = require('../config/db');
const { emitToUser } = require('../socket');

// Helper to get or create conversation
async function getOrCreateConversation(userA, userB) {
  const u1 = Math.min(userA, userB);
  const u2 = Math.max(userA, userB);

  const [existing] = await pool.query(
    'SELECT id FROM conversations WHERE user1_id = ? AND user2_id = ?',
    [u1, u2]
  );

  if (existing.length > 0) {
    return existing[0].id;
  }

  const [inserted] = await pool.query(
    'INSERT INTO conversations (user1_id, user2_id) VALUES (?, ?)',
    [u1, u2]
  );

  return inserted.insertId;
}

// GET /api/messages/:userId
// Fetch message history between current user and target user with pagination
exports.getMessages = async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const targetUserId = parseInt(req.params.userId, 10);
    const limit = parseInt(req.query.limit, 10) || 50;
    const beforeId = req.query.before_id ? parseInt(req.query.before_id, 10) : null;

    if (isNaN(targetUserId) || targetUserId === currentUserId) {
      return res.status(400).json({ success: false, message: 'Invalid target user.' });
    }

    const conversationId = await getOrCreateConversation(currentUserId, targetUserId);

    const [convoMeta] = await pool.query(
      'SELECT disappear_minutes FROM conversations WHERE id = ?',
      [conversationId]
    );
    const disappearMinutes = convoMeta.length > 0 ? convoMeta[0].disappear_minutes : null;

    // Build query with optional pagination (load older messages)
    let query = `
      SELECT 
        m.id, m.conversation_id, m.sender_id, m.receiver_id, m.content, m.type, m.file_url,
        m.reply_to_id, m.status, m.deleted_for_everyone, m.is_edited, m.expires_at, m.created_at,
        r.content AS reply_content, r.type AS reply_type, r.sender_id AS reply_sender_id
      FROM messages m
      LEFT JOIN messages r ON m.reply_to_id = r.id
      WHERE m.conversation_id = ?
        AND NOT (m.sender_id = ? AND m.deleted_by_sender = TRUE)
        AND NOT (m.receiver_id = ? AND m.deleted_by_receiver = TRUE)
        AND (m.expires_at IS NULL OR m.expires_at > NOW())
    `;

    const params = [conversationId, currentUserId, currentUserId];

    if (beforeId) {
      query += ` AND m.id < ?`;
      params.push(beforeId);
    }

    query += ` ORDER BY m.id DESC LIMIT ?`;
    params.push(limit);

    const [rows] = await pool.query(query, params);

    // Fetch reactions for these messages
    const reactionsMap = new Map();
    if (rows.length > 0) {
      const msgIds = rows.map((m) => m.id);
      const [reactionRows] = await pool.query(
        'SELECT message_id, user_id, emoji FROM message_reactions WHERE message_id IN (?)',
        [msgIds]
      );
      for (const r of reactionRows) {
        if (!reactionsMap.has(r.message_id)) {
          reactionsMap.set(r.message_id, []);
        }
        reactionsMap.get(r.message_id).push({ user_id: r.user_id, emoji: r.emoji });
      }
    }

    // Map messages, masking deleted_for_everyone
    const formatted = rows.map((m) => {
      const isDeleted = Boolean(m.deleted_for_everyone);
      return {
        id: m.id,
        conversation_id: m.conversation_id,
        sender_id: m.sender_id,
        receiver_id: m.receiver_id,
        content: isDeleted ? '🚫 This message was deleted' : m.content,
        type: isDeleted ? 'text' : m.type,
        file_url: isDeleted ? null : m.file_url,
        reply_to_id: m.reply_to_id,
        reply_to: m.reply_to_id ? {
          id: m.reply_to_id,
          content: m.reply_content,
          type: m.reply_type,
          sender_id: m.reply_sender_id
        } : null,
        status: m.status,
        deleted_for_everyone: isDeleted,
        is_edited: Boolean(m.is_edited),
        expires_at: m.expires_at,
        reactions: isDeleted ? [] : reactionsMap.get(m.id) || [],
        created_at: m.created_at
      };
    });

    // Return in chronological order (oldest to newest)
    formatted.reverse();

    // Mark messages sent by target user to current user as 'seen'
    await pool.query(
      `UPDATE messages 
       SET status = 'seen' 
       WHERE conversation_id = ? AND receiver_id = ? AND status != 'seen'`,
      [conversationId, currentUserId]
    );

    return res.status(200).json({
      success: true,
      conversation_id: conversationId,
      disappear_minutes: disappearMinutes,
      messages: formatted,
      has_more: rows.length === limit
    });
  } catch (error) {
    console.error('getMessages error:', error);
    return res.status(500).json({ success: false, message: 'Failed to retrieve messages.' });
  }
};

// POST /api/messages
// REST fallback for sending message
exports.sendMessage = async (req, res) => {
  try {
    const senderId = req.user.id;
    const { receiver_id, content, type = 'text', file_url = null, reply_to_id = null } = req.body;

    if (!receiver_id || (!content && !file_url)) {
      return res.status(400).json({ success: false, message: 'Receiver and message content/file are required.' });
    }

    const conversationId = await getOrCreateConversation(senderId, receiver_id);

    const [convoMeta] = await pool.query(
      'SELECT disappear_minutes FROM conversations WHERE id = ?',
      [conversationId]
    );
    const disappearMinutes = convoMeta.length > 0 ? convoMeta[0].disappear_minutes : null;
    const expiresAt = disappearMinutes ? new Date(Date.now() + disappearMinutes * 60 * 1000) : null;

    // Check receiver online status
    const [receiverRows] = await pool.query('SELECT is_online FROM users WHERE id = ?', [receiver_id]);
    const isOnline = receiverRows.length > 0 && Boolean(receiverRows[0].is_online);
    const initialStatus = isOnline ? 'delivered' : 'sent';

    const [result] = await pool.query(
      `INSERT INTO messages 
        (conversation_id, sender_id, receiver_id, content, type, file_url, reply_to_id, status, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [conversationId, senderId, receiver_id, content || '', type, file_url, reply_to_id, initialStatus, expiresAt]
    );

    const messageId = result.insertId;

    // Fetch reply details if exists
    let replyInfo = null;
    if (reply_to_id) {
      const [replyRows] = await pool.query(
        'SELECT id, content, type, sender_id FROM messages WHERE id = ?',
        [reply_to_id]
      );
      if (replyRows.length > 0) replyInfo = replyRows[0];
    }

    const message = {
      id: messageId,
      conversation_id: conversationId,
      sender_id: senderId,
      receiver_id: parseInt(receiver_id, 10),
      content,
      type,
      file_url,
      reply_to_id,
      reply_to: replyInfo,
      status: initialStatus,
      deleted_for_everyone: false,
      is_edited: false,
      expires_at: expiresAt,
      reactions: [],
      created_at: new Date()
    };

    const io = req.app.get('io');
    if (io) {
      emitToUser(io, receiver_id, 'receive_message', message);
    }

    return res.status(201).json({ success: true, message });
  } catch (error) {
    console.error('sendMessage error:', error);
    return res.status(500).json({ success: false, message: 'Failed to send message.' });
  }
};

// DELETE /api/messages/:id
// Delete message for me or for everyone
exports.deleteMessage = async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const messageId = parseInt(req.params.id, 10);
    const { deleteFor = 'everyone' } = req.body; // 'everyone' or 'me'

    const [rows] = await pool.query(
      'SELECT id, sender_id, receiver_id, conversation_id FROM messages WHERE id = ?',
      [messageId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Message not found.' });
    }

    const message = rows[0];

    if (deleteFor === 'everyone') {
      if (message.sender_id !== currentUserId) {
        return res.status(403).json({ success: false, message: 'You can only delete your own messages for everyone.' });
      }

      await pool.query(
        'UPDATE messages SET deleted_for_everyone = TRUE, content = NULL, file_url = NULL WHERE id = ?',
        [messageId]
      );

      return res.status(200).json({
        success: true,
        message: 'Message deleted for everyone',
        deleted_message: {
          id: messageId,
          conversation_id: message.conversation_id,
          deleted_for_everyone: true
        }
      });
    } else {
      // Delete for me
      if (message.sender_id === currentUserId) {
        await pool.query('UPDATE messages SET deleted_by_sender = TRUE WHERE id = ?', [messageId]);
      } else if (message.receiver_id === currentUserId) {
        await pool.query('UPDATE messages SET deleted_by_receiver = TRUE WHERE id = ?', [messageId]);
      } else {
        return res.status(403).json({ success: false, message: 'Not authorized.' });
      }

      return res.status(200).json({
        success: true,
        message: 'Message deleted for you',
        deleted_message_id: messageId
      });
    }
  } catch (error) {
    console.error('deleteMessage error:', error);
    return res.status(500).json({ success: false, message: 'Failed to delete message.' });
  }
};

// POST /api/messages/seen/:senderId
exports.markSeen = async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const senderId = parseInt(req.params.senderId, 10);

    await pool.query(
      `UPDATE messages 
       SET status = 'seen' 
       WHERE sender_id = ? AND receiver_id = ? AND status != 'seen'`,
      [senderId, currentUserId]
    );

    return res.status(200).json({ success: true, message: 'Messages marked as seen' });
  } catch (error) {
    console.error('markSeen error:', error);
    return res.status(500).json({ success: false, message: 'Failed to mark messages as seen.' });
  }
};

// DELETE /api/messages/clear/:userId
// Clears all messages in a conversation (for current user or for everyone)
exports.clearChat = async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const targetUserId = parseInt(req.params.userId, 10);
    const mode = req.body?.mode || req.query?.mode || 'me'; // 'me' | 'everyone'

    if (isNaN(targetUserId) || targetUserId === currentUserId) {
      return res.status(400).json({ success: false, message: 'Invalid target user.' });
    }

    const u1 = Math.min(currentUserId, targetUserId);
    const u2 = Math.max(currentUserId, targetUserId);

    const [convoRows] = await pool.query(
      'SELECT id FROM conversations WHERE user1_id = ? AND user2_id = ?',
      [u1, u2]
    );

    if (convoRows.length === 0) {
      return res.status(200).json({ success: true, message: 'Chat cleared.', mode });
    }

    const conversationId = convoRows[0].id;

    if (mode === 'everyone') {
      await pool.query('DELETE FROM messages WHERE conversation_id = ?', [conversationId]);

      const io = req.app.get('io');
      if (io) {
        emitToUser(io, targetUserId, 'chat_cleared', { userId: currentUserId });
      }
    } else {
      await pool.query(
        'UPDATE messages SET deleted_by_sender = TRUE WHERE conversation_id = ? AND sender_id = ?',
        [conversationId, currentUserId]
      );
      await pool.query(
        'UPDATE messages SET deleted_by_receiver = TRUE WHERE conversation_id = ? AND receiver_id = ?',
        [conversationId, currentUserId]
      );
      // Hard-delete rows where both participants have cleared/deleted to save Clever Cloud storage
      await pool.query(
        'DELETE FROM messages WHERE conversation_id = ? AND deleted_by_sender = TRUE AND deleted_by_receiver = TRUE',
        [conversationId]
      );
    }

    return res.status(200).json({ success: true, message: 'Chat cleared.', mode });
  } catch (error) {
    console.error('clearChat error:', error);
    return res.status(500).json({ success: false, message: 'Failed to clear chat.' });
  }
};

// PUT /api/messages/disappear/:userId
// Sets disappearing message timer for a 1-to-1 conversation (null, 15, 30, 60, 120, 600 minutes)
exports.setDisappearTimer = async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const targetUserId = parseInt(req.params.userId, 10);
    const rawMinutes = req.body?.minutes;
    const allowed = [null, 15, 30, 60, 120, 600];

    const minutes = rawMinutes === null || rawMinutes === '' || rawMinutes === 0 ? null : parseInt(rawMinutes, 10);

    if (isNaN(targetUserId) || targetUserId === currentUserId) {
      return res.status(400).json({ success: false, message: 'Invalid target user.' });
    }

    if (!allowed.includes(minutes)) {
      return res.status(400).json({
        success: false,
        message: 'Allowed durations: Off (null), 15m, 30m, 1h (60), 2h (120), 10h (600).'
      });
    }

    const conversationId = await getOrCreateConversation(currentUserId, targetUserId);
    await pool.query('UPDATE conversations SET disappear_minutes = ? WHERE id = ?', [minutes, conversationId]);

    const io = req.app.get('io');
    if (io) {
      emitToUser(io, targetUserId, 'disappear_timer_updated', { userId: currentUserId, minutes });
      emitToUser(io, currentUserId, 'disappear_timer_updated', { userId: targetUserId, minutes });
    }

    return res.status(200).json({
      success: true,
      disappear_minutes: minutes
    });
  } catch (error) {
    console.error('setDisappearTimer error:', error);
    return res.status(500).json({ success: false, message: 'Failed to update disappearing message timer.' });
  }
};

// POST /api/messages/:id/react
// Toggle or set an emoji reaction on a message (REST fallback)
exports.reactMessage = async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const messageId = parseInt(req.params.id, 10);
    const { emoji } = req.body;

    if (!messageId || !emoji) {
      return res.status(400).json({ success: false, message: 'Message ID and emoji are required.' });
    }

    const [msgRows] = await pool.query(
      'SELECT id, sender_id, receiver_id FROM messages WHERE id = ?',
      [messageId]
    );
    if (msgRows.length === 0) {
      return res.status(404).json({ success: false, message: 'Message not found.' });
    }

    const msg = msgRows[0];
    if (msg.sender_id !== currentUserId && msg.receiver_id !== currentUserId) {
      return res.status(403).json({ success: false, message: 'Not authorized.' });
    }

    const [existing] = await pool.query(
      'SELECT id, emoji FROM message_reactions WHERE message_id = ? AND user_id = ?',
      [messageId, currentUserId]
    );

    if (existing.length > 0 && existing[0].emoji === emoji) {
      await pool.query('DELETE FROM message_reactions WHERE id = ?', [existing[0].id]);
    } else {
      await pool.query(
        `INSERT INTO message_reactions (message_id, user_id, emoji)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE emoji = VALUES(emoji)`,
        [messageId, currentUserId, emoji]
      );
    }

    const [reactions] = await pool.query(
      'SELECT user_id, emoji FROM message_reactions WHERE message_id = ?',
      [messageId]
    );

    const io = req.app.get('io');
    if (io) {
      emitToUser(io, msg.sender_id, 'message_reaction_updated', { message_id: messageId, reactions });
      emitToUser(io, msg.receiver_id, 'message_reaction_updated', { message_id: messageId, reactions });
    }

    return res.status(200).json({ success: true, message_id: messageId, reactions });
  } catch (error) {
    console.error('reactMessage error:', error);
    return res.status(500).json({ success: false, message: 'Failed to react to message.' });
  }
};

// PUT /api/messages/:id
// Edit an existing sent text message
exports.editMessage = async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const messageId = parseInt(req.params.id, 10);
    const newContent = typeof req.body?.content === 'string' ? req.body.content.trim() : '';

    if (!messageId || !newContent) {
      return res.status(400).json({ success: false, message: 'Message ID and non-empty content are required.' });
    }

    const [rows] = await pool.query(
      'SELECT id, conversation_id, sender_id, receiver_id, type, deleted_for_everyone FROM messages WHERE id = ?',
      [messageId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Message not found.' });
    }

    const msg = rows[0];
    if (msg.sender_id !== currentUserId) {
      return res.status(403).json({ success: false, message: 'You can only edit your own messages.' });
    }
    if (msg.type !== 'text' || msg.deleted_for_everyone) {
      return res.status(400).json({ success: false, message: 'Only active text messages can be edited.' });
    }

    await pool.query('UPDATE messages SET content = ?, is_edited = TRUE WHERE id = ?', [newContent, messageId]);

    const payload = {
      message_id: messageId,
      conversation_id: msg.conversation_id,
      content: newContent,
      is_edited: true
    };

    const io = req.app.get('io');
    if (io) {
      emitToUser(io, msg.sender_id, 'message_edited', payload);
      emitToUser(io, msg.receiver_id, 'message_edited', payload);
    }

    return res.status(200).json({ success: true, ...payload });
  } catch (error) {
    console.error('editMessage error:', error);
    return res.status(500).json({ success: false, message: 'Failed to edit message.' });
  }
};
