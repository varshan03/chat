const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../middleware/auth');
const pool = require('../config/db');
const { initCallSocket } = require('./call');

// Map: userId -> Set of socketIds
const userSockets = new Map();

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

function isUserOnline(userId) {
  const id = parseInt(userId, 10);
  const sockets = userSockets.get(id);
  return Boolean(sockets && sockets.size > 0);
}

function getOnlineUserIds() {
  const ids = [];
  for (const [id, sockets] of userSockets.entries()) {
    if (sockets && sockets.size > 0) {
      ids.push(id);
    }
  }
  return ids;
}

function initSocket(io) {
  // Clear any stale is_online flags left behind by a previous server restart/crash
  pool.query('UPDATE users SET is_online = FALSE WHERE is_online = TRUE').catch((err) => {
    console.warn('[Socket] Failed to reset stale online flags on startup:', err.message);
  });

  // Authentication middleware for Socket.IO
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (!token) {
      return next(new Error('Authentication error: Token required'));
    }

    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      socket.user = decoded; // { id, username, display_name }
      next();
    } catch (err) {
      return next(new Error('Authentication error: Invalid token'));
    }
  });

  io.on('connection', async (socket) => {
    const userId = socket.user.id;
    console.log(`[Socket] User connected: ${socket.user.username} (ID: ${userId}), socket: ${socket.id}`);

    // Register socket id for user
    if (!userSockets.has(userId)) {
      userSockets.set(userId, new Set());
    }
    const socketsForUser = userSockets.get(userId);
    socketsForUser.add(socket.id);

    // Send exact live online users list to this newly connected client
    socket.emit('online_users_list', { userIds: getOnlineUserIds() });

    // Update user status in database to online
    try {
      await pool.query('UPDATE users SET is_online = TRUE, last_seen = NOW() WHERE id = ?', [userId]);
      // Broadcast user_online to all connected clients when first socket connects
      if (socketsForUser.size === 1) {
        io.emit('user_online', { userId, is_online: true });
      }

      // Check any pending messages sent to this user that were 'sent' and mark them 'delivered'
      const [pendingRows] = await pool.query(
        `SELECT DISTINCT sender_id, conversation_id 
         FROM messages 
         WHERE receiver_id = ? AND status = 'sent'`,
        [userId]
      );

      if (pendingRows.length > 0) {
        await pool.query(
          `UPDATE messages SET status = 'delivered' WHERE receiver_id = ? AND status = 'sent'`,
          [userId]
        );

        // Notify senders that their messages were delivered
        for (const row of pendingRows) {
          const senderSockets = userSockets.get(row.sender_id);
          if (senderSockets) {
            for (const sId of senderSockets) {
              io.to(sId).emit('message_status_updated', {
                conversation_id: row.conversation_id,
                status: 'delivered'
              });
            }
          }
        }
      }
    } catch (err) {
      console.error('[Socket] Error updating online status:', err.message);
    }

    // 1. SEND MESSAGE
    socket.on('send_message', async (data, callback) => {
      console.log(`[Socket] Received send_message from user ${userId} to ${data?.receiver_id}:`, data?.content);
      try {
        const { receiver_id, content, type = 'text', file_url = null, reply_to_id = null } = data;
        const targetUserId = parseInt(receiver_id, 10);

        if (!targetUserId || (!content && !file_url)) {
          if (callback) callback({ success: false, error: 'Invalid message payload' });
          return;
        }

        const conversationId = await getOrCreateConversation(userId, targetUserId);

        const [convoMeta] = await pool.query(
          'SELECT disappear_minutes FROM conversations WHERE id = ?',
          [conversationId]
        );
        const disappearMinutes = convoMeta.length > 0 ? convoMeta[0].disappear_minutes : null;
        const expiresAt = disappearMinutes ? new Date(Date.now() + disappearMinutes * 60 * 1000) : null;

        // Check if recipient is currently online
        const isRecipientOnline = userSockets.has(targetUserId) && userSockets.get(targetUserId).size > 0;
        const initialStatus = isRecipientOnline ? 'delivered' : 'sent';

        const [result] = await pool.query(
          `INSERT INTO messages 
            (conversation_id, sender_id, receiver_id, content, type, file_url, reply_to_id, status, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
          [conversationId, userId, targetUserId, content || '', type, file_url, reply_to_id, initialStatus, expiresAt]
        );

        const messageId = result.insertId;

        // Fetch reply details if any
        let replyInfo = null;
        if (reply_to_id) {
          const [replyRows] = await pool.query(
            'SELECT id, content, type, sender_id FROM messages WHERE id = ?',
            [reply_to_id]
          );
          if (replyRows.length > 0) replyInfo = replyRows[0];
        }

        const newMsg = {
          id: messageId,
          conversation_id: conversationId,
          sender_id: userId,
          receiver_id: targetUserId,
          content: content || '',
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

        // Emit to recipient's sockets if online
        if (isRecipientOnline) {
          const recipientSockets = userSockets.get(targetUserId);
          for (const sId of recipientSockets) {
            io.to(sId).emit('receive_message', newMsg);
          }
        }

        // Also emit to sender's other sockets (for multi-tab / multi-device sync)
        const senderSockets = userSockets.get(userId);
        if (senderSockets) {
          for (const sId of senderSockets) {
            if (sId !== socket.id) {
              io.to(sId).emit('receive_message', newMsg);
            }
          }
        }

        if (callback) {
          callback({ success: true, message: newMsg });
        }
      } catch (err) {
        console.error('[Socket] send_message error:', err);
        if (callback) callback({ success: false, error: err.message });
      }
    });

    // 2. TYPING INDICATOR
    socket.on('typing', ({ receiver_id }) => {
      const targetUserId = parseInt(receiver_id, 10);
      const recipientSockets = userSockets.get(targetUserId);
      if (recipientSockets) {
        for (const sId of recipientSockets) {
          io.to(sId).emit('typing', { sender_id: userId });
        }
      }
    });

    socket.on('stop_typing', ({ receiver_id }) => {
      const targetUserId = parseInt(receiver_id, 10);
      const recipientSockets = userSockets.get(targetUserId);
      if (recipientSockets) {
        for (const sId of recipientSockets) {
          io.to(sId).emit('stop_typing', { sender_id: userId });
        }
      }
    });

    // 3. MESSAGE SEEN (Blue double ticks)
    socket.on('message_seen', async ({ sender_id }) => {
      try {
        const targetSenderId = parseInt(sender_id, 10);
        if (!targetSenderId) return;

        // Update all unread messages from this sender to current user
        await pool.query(
          `UPDATE messages 
           SET status = 'seen' 
           WHERE sender_id = ? AND receiver_id = ? AND status != 'seen'`,
          [targetSenderId, userId]
        );

        // Notify the original sender that their messages have been seen
        const senderSockets = userSockets.get(targetSenderId);
        if (senderSockets) {
          for (const sId of senderSockets) {
            io.to(sId).emit('message_seen', {
              seen_by: userId,
              status: 'seen'
            });
          }
        }
      } catch (err) {
        console.error('[Socket] message_seen error:', err.message);
      }
    });

    // 4. MESSAGE DELIVERED
    socket.on('message_delivered', async ({ message_id, sender_id }) => {
      try {
        if (message_id) {
          await pool.query(
            `UPDATE messages SET status = 'delivered' WHERE id = ? AND status = 'sent'`,
            [message_id]
          );
        }
        const senderSockets = userSockets.get(parseInt(sender_id, 10));
        if (senderSockets) {
          for (const sId of senderSockets) {
            io.to(sId).emit('message_delivered', { message_id, status: 'delivered' });
          }
        }
      } catch (err) {
        console.error('[Socket] message_delivered error:', err.message);
      }
    });

    // 5. DELETE MESSAGE
    socket.on('delete_message', async ({ message_id, delete_for, receiver_id }, callback) => {
      try {
        const msgId = parseInt(message_id, 10);
        const [rows] = await pool.query('SELECT * FROM messages WHERE id = ?', [msgId]);
        if (rows.length === 0) {
          if (callback) callback({ success: false, error: 'Message not found' });
          return;
        }

        const msg = rows[0];

        if (delete_for === 'everyone') {
          if (msg.sender_id !== userId) {
            if (callback) callback({ success: false, error: 'Unauthorized to delete for everyone' });
            return;
          }

          await pool.query(
            'UPDATE messages SET deleted_for_everyone = TRUE, content = NULL, file_url = NULL WHERE id = ?',
            [msgId]
          );

          // Broadcast to recipient and sender sockets
          const notifyUserIds = [msg.sender_id, msg.receiver_id];
          for (const uId of notifyUserIds) {
            const sockets = userSockets.get(uId);
            if (sockets) {
              for (const sId of sockets) {
                io.to(sId).emit('message_deleted', {
                  message_id: msgId,
                  conversation_id: msg.conversation_id,
                  deleted_for_everyone: true
                });
              }
            }
          }
        } else {
          // Delete for me
          if (msg.sender_id === userId) {
            await pool.query('UPDATE messages SET deleted_by_sender = TRUE WHERE id = ?', [msgId]);
          } else if (msg.receiver_id === userId) {
            await pool.query('UPDATE messages SET deleted_by_receiver = TRUE WHERE id = ?', [msgId]);
          }

          socket.emit('message_deleted', {
            message_id: msgId,
            conversation_id: msg.conversation_id,
            deleted_for_everyone: false
          });
        }

        if (callback) callback({ success: true });
      } catch (err) {
        console.error('[Socket] delete_message error:', err.message);
        if (callback) callback({ success: false, error: err.message });
      }
    });

    // 5B. REACT TO MESSAGE / PHOTO / VIDEO
    socket.on('react_message', async (data, callback) => {
      try {
        const msgId = parseInt(data?.message_id, 10);
        const emoji = String(data?.emoji || '').trim();

        if (!msgId || !emoji) {
          if (callback) callback({ success: false, error: 'Invalid reaction payload' });
          return;
        }

        const [msgRows] = await pool.query(
          'SELECT id, sender_id, receiver_id FROM messages WHERE id = ?',
          [msgId]
        );

        if (msgRows.length === 0) {
          if (callback) callback({ success: false, error: 'Message not found' });
          return;
        }

        const msg = msgRows[0];
        if (msg.sender_id !== userId && msg.receiver_id !== userId) {
          if (callback) callback({ success: false, error: 'Unauthorized' });
          return;
        }

        const [existing] = await pool.query(
          'SELECT id, emoji FROM message_reactions WHERE message_id = ? AND user_id = ?',
          [msgId, userId]
        );

        if (existing.length > 0 && existing[0].emoji === emoji) {
          await pool.query('DELETE FROM message_reactions WHERE id = ?', [existing[0].id]);
        } else {
          await pool.query(
            `INSERT INTO message_reactions (message_id, user_id, emoji)
             VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE emoji = VALUES(emoji)`,
            [msgId, userId, emoji]
          );
        }

        const [reactions] = await pool.query(
          'SELECT user_id, emoji FROM message_reactions WHERE message_id = ?',
          [msgId]
        );

        const notifyUserIds = [msg.sender_id, msg.receiver_id];
        for (const uId of notifyUserIds) {
          const sockets = userSockets.get(uId);
          if (sockets) {
            for (const sId of sockets) {
              io.to(sId).emit('message_reaction_updated', {
                message_id: msgId,
                reactions
              });
            }
          }
        }

        if (callback) callback({ success: true, message_id: msgId, reactions });
      } catch (err) {
        console.error('[Socket] react_message error:', err.message);
        if (callback) callback({ success: false, error: err.message });
      }
    });

    // 5C. EDIT SENT TEXT MESSAGE
    socket.on('edit_message', async (data, callback) => {
      try {
        const msgId = parseInt(data?.message_id, 10);
        const newContent = typeof data?.content === 'string' ? data.content.trim() : '';

        if (!msgId || !newContent) {
          if (callback) callback({ success: false, error: 'Invalid edit payload' });
          return;
        }

        const [msgRows] = await pool.query(
          'SELECT id, conversation_id, sender_id, receiver_id, type, deleted_for_everyone FROM messages WHERE id = ?',
          [msgId]
        );

        if (msgRows.length === 0) {
          if (callback) callback({ success: false, error: 'Message not found' });
          return;
        }

        const msg = msgRows[0];
        if (msg.sender_id !== userId) {
          if (callback) callback({ success: false, error: 'You can only edit your own messages' });
          return;
        }
        if (msg.type !== 'text' || msg.deleted_for_everyone) {
          if (callback) callback({ success: false, error: 'Only active text messages can be edited' });
          return;
        }

        await pool.query('UPDATE messages SET content = ?, is_edited = TRUE WHERE id = ?', [newContent, msgId]);

        const payload = {
          message_id: msgId,
          conversation_id: msg.conversation_id,
          content: newContent,
          is_edited: true
        };

        const notifyUserIds = [msg.sender_id, msg.receiver_id];
        for (const uId of notifyUserIds) {
          const sockets = userSockets.get(uId);
          if (sockets) {
            for (const sId of sockets) {
              io.to(sId).emit('message_edited', payload);
            }
          }
        }

        if (callback) callback({ success: true, ...payload });
      } catch (err) {
        console.error('[Socket] edit_message error:', err.message);
        if (callback) callback({ success: false, error: err.message });
      }
    });

    // Initialize Call & WebRTC signaling events for this socket
    initCallSocket(io, socket, userSockets);

    // 6. DISCONNECT
    socket.on('disconnect', async () => {
      console.log(`[Socket] User disconnected: ${socket.user.username}, socket: ${socket.id}`);
      if (userSockets.has(userId)) {
        const sockets = userSockets.get(userId);
        sockets.delete(socket.id);
        if (sockets.size === 0) {
          userSockets.delete(userId);

          try {
            const now = new Date();
            await pool.query('UPDATE users SET is_online = FALSE, last_seen = ? WHERE id = ?', [now, userId]);
            io.emit('user_offline', { userId, last_seen: now, is_online: false });
          } catch (err) {
            console.error('[Socket] Error on disconnect update:', err.message);
          }
        }
      }
    });
  });
}

function emitToUser(io, userId, event, payload) {
  if (!io) return false;
  const sockets = userSockets.get(parseInt(userId, 10));
  if (!sockets || sockets.size === 0) return false;
  for (const sId of sockets) {
    io.to(sId).emit(event, payload);
  }
  return true;
}

module.exports = { initSocket, emitToUser, isUserOnline, getOnlineUserIds };
