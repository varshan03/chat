const pool = require('../config/db');

// Map: userId -> { callId, peerId, role, timeoutId, callType }
const activeCalls = new Map();

// Helper to format duration: 155 -> "2:35"
function formatDuration(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

// Log call record into conversation messages so it shows inside the chat
async function logCallToChat(io, userSockets, callerId, receiverId, callType, status, duration = 0) {
  try {
    const u1 = Math.min(callerId, receiverId);
    const u2 = Math.max(callerId, receiverId);

    const [convoRows] = await pool.query(
      'SELECT id FROM conversations WHERE user1_id = ? AND user2_id = ?',
      [u1, u2]
    );

    let convoId;
    if (convoRows.length === 0) {
      const [insertRes] = await pool.query(
        'INSERT INTO conversations (user1_id, user2_id) VALUES (?, ?)',
        [u1, u2]
      );
      convoId = insertRes.insertId;
    } else {
      convoId = convoRows[0].id;
    }

    let textContent = '';
    const icon = callType === 'video' ? '📹' : '📞';
    const typeLabel = callType === 'video' ? 'Video call' : 'Voice call';

    if (status === 'answered') {
      textContent = `${icon} ${typeLabel} · ${formatDuration(duration)}`;
    } else if (status === 'rejected') {
      textContent = `${icon} Declined ${typeLabel.toLowerCase()}`;
    } else {
      textContent = `${icon} Missed ${typeLabel.toLowerCase()}`;
    }

    const [msgRes] = await pool.query(
      `INSERT INTO messages 
        (conversation_id, sender_id, receiver_id, content, type, status, created_at)
       VALUES (?, ?, ?, ?, 'text', 'seen', NOW())`,
      [convoId, callerId, receiverId, textContent]
    );

    const callMsg = {
      id: msgRes.insertId,
      conversation_id: convoId,
      sender_id: callerId,
      receiver_id: receiverId,
      content: textContent,
      type: 'text',
      status: 'seen',
      deleted_for_everyone: false,
      created_at: new Date()
    };

    // Emit to both caller and receiver
    const notifyUsers = [callerId, receiverId];
    for (const uId of notifyUsers) {
      const sockets = userSockets.get(uId);
      if (sockets) {
        for (const sId of sockets) {
          io.to(sId).emit('receive_message', callMsg);
          io.to(sId).emit('call_history_updated', { callId: null });
        }
      }
    }
  } catch (err) {
    console.error('logCallToChat error:', err.message);
  }
}

function initCallSocket(io, socket, userSockets) {
  const userId = socket.user.id;
  console.log(`[Call Socket Registered] userId: ${userId}, socket: ${socket.id}`);

  // Helper to emit to all sockets of a user
  const emitToUser = (targetUserId, event, data) => {
    const sockets = userSockets.get(parseInt(targetUserId, 10));
    if (sockets) {
      for (const sId of sockets) {
        io.to(sId).emit(event, data);
      }
    }
  };

  // 1. INITIATE CALL (call_user)
  socket.on('call_user', async (data, callback) => {
    console.log(`[Socket Call] call_user from ${userId} to ${data?.toUserId}, type: ${data?.callType}`);
    try {
      const { toUserId, callType = 'voice', offer } = data;
      const targetUserId = parseInt(toUserId, 10);

      if (!targetUserId || targetUserId === userId) {
        if (callback) callback({ success: false, error: 'Invalid recipient' });
        return;
      }

      // Check if target user is online
      const isTargetOnline = userSockets.has(targetUserId) && userSockets.get(targetUserId).size > 0;
      if (!isTargetOnline) {
        socket.emit('call_unavailable', {
          toUserId: targetUserId,
          reason: 'User is offline'
        });
        if (callback) callback({ success: false, error: 'User is offline' });
        return;
      }

      // Check if receiver is already in a call
      if (activeCalls.has(targetUserId)) {
        socket.emit('call_busy', {
          toUserId: targetUserId,
          reason: 'User is busy on another call'
        });
        if (callback) callback({ success: false, error: 'User is busy' });
        return;
      }

      // Check if caller is already in a call
      if (activeCalls.has(userId)) {
        socket.emit('call_busy', {
          toUserId: targetUserId,
          reason: 'You are already on an active call'
        });
        if (callback) callback({ success: false, error: 'You are already in an active call' });
        return;
      }

      // Create call record in MySQL (default status = 'missed')
      const [result] = await pool.query(
        `INSERT INTO calls (caller_id, receiver_id, call_type, status, created_at)
         VALUES (?, ?, ?, 'missed', NOW())`,
        [userId, targetUserId, callType]
      );
      const callId = result.insertId;

      // Set 30-second unanswered timeout
      const timeoutId = setTimeout(async () => {
        if (activeCalls.has(userId) && activeCalls.get(userId).callId === callId) {
          activeCalls.delete(userId);
          activeCalls.delete(targetUserId);

          emitToUser(userId, 'call_timeout', { callId, toUserId: targetUserId });
          emitToUser(targetUserId, 'call_timeout', { callId, fromUserId: userId });

          // Update status in DB
          try {
            await pool.query(
              `UPDATE calls SET status = 'missed', ended_at = NOW() WHERE id = ?`,
              [callId]
            );
            await logCallToChat(io, userSockets, userId, targetUserId, callType, 'missed', 0);
          } catch (err) {
            console.error('Call timeout DB error:', err.message);
          }
        }
      }, 30000);

      // Track active call state
      activeCalls.set(userId, {
        callId,
        peerId: targetUserId,
        role: 'caller',
        timeoutId,
        callType
      });
      activeCalls.set(targetUserId, {
        callId,
        peerId: userId,
        role: 'receiver',
        timeoutId,
        callType
      });

      // Send incoming_call to receiver
      emitToUser(targetUserId, 'incoming_call', {
        callId,
        caller: {
          id: socket.user.id,
          username: socket.user.username,
          display_name: socket.user.display_name,
          avatar: socket.user.avatar
        },
        callType,
        offer
      });

      if (callback) callback({ success: true, callId });
    } catch (err) {
      console.error('[Call] call_user error:', err);
      if (callback) callback({ success: false, error: err.message });
    }
  });

  // 2. ANSWER CALL (answer_call)
  socket.on('answer_call', async (data) => {
    try {
      const { toUserId, answer, callId } = data;
      const targetUserId = parseInt(toUserId, 10);

      const callInfo = activeCalls.get(userId);
      if (callInfo && callInfo.timeoutId) {
        clearTimeout(callInfo.timeoutId);
        callInfo.timeoutId = null;
      }
      const peerCallInfo = activeCalls.get(targetUserId);
      if (peerCallInfo && peerCallInfo.timeoutId) {
        clearTimeout(peerCallInfo.timeoutId);
        peerCallInfo.timeoutId = null;
      }

      // Update call status in database to answered
      if (callId) {
        await pool.query(
          `UPDATE calls SET status = 'answered', started_at = NOW() WHERE id = ?`,
          [callId]
        );
      }

      // Notify caller that call was answered
      emitToUser(targetUserId, 'call_answered', {
        callId,
        fromUserId: userId,
        answer
      });
    } catch (err) {
      console.error('[Call] answer_call error:', err);
    }
  });

  // 3. ICE CANDIDATE EXCHANGE
  socket.on('ice_candidate', (data) => {
    const { toUserId, candidate } = data;
    emitToUser(toUserId, 'ice_candidate', {
      fromUserId: userId,
      candidate
    });
  });

  // 4. REJECT CALL (reject_call)
  socket.on('reject_call', async (data) => {
    try {
      const { toUserId, callId } = data;
      const targetUserId = parseInt(toUserId, 10);

      const callInfo = activeCalls.get(userId);
      if (callInfo && callInfo.timeoutId) {
        clearTimeout(callInfo.timeoutId);
      }
      activeCalls.delete(userId);
      activeCalls.delete(targetUserId);

      if (callId) {
        await pool.query(
          `UPDATE calls SET status = 'rejected', ended_at = NOW() WHERE id = ?`,
          [callId]
        );
        const callType = callInfo?.callType || 'voice';
        await logCallToChat(io, userSockets, targetUserId, userId, callType, 'rejected', 0);
      }

      emitToUser(targetUserId, 'call_rejected', {
        callId,
        fromUserId: userId
      });
    } catch (err) {
      console.error('[Call] reject_call error:', err);
    }
  });

  // 4B. CALL BUSY (client reports busy)
  socket.on('call_busy', (data) => {
    const targetUserId = parseInt(data?.toUserId, 10);
    if (targetUserId) {
      emitToUser(targetUserId, 'call_busy', {
        callId: data?.callId,
        fromUserId: userId,
        reason: 'User is busy on another call'
      });
    }
  });

  // 5. END CALL (end_call)
  socket.on('end_call', async (data) => {
    try {
      const { toUserId, callId, duration = 0 } = data;
      const targetUserId = parseInt(toUserId, 10);

      const callInfo = activeCalls.get(userId);
      if (callInfo && callInfo.timeoutId) {
        clearTimeout(callInfo.timeoutId);
      }
      activeCalls.delete(userId);
      activeCalls.delete(targetUserId);

      if (callId) {
        await pool.query(
          `UPDATE calls 
           SET ended_at = NOW(), 
               duration_seconds = GREATEST(duration_seconds, ?) 
           WHERE id = ?`,
          [Math.round(duration), callId]
        );

        const callType = callInfo?.callType || 'voice';
        const status = duration > 0 ? 'answered' : 'missed';
        const callerId = callInfo?.role === 'caller' ? userId : targetUserId;
        const receiverId = callInfo?.role === 'caller' ? targetUserId : userId;
        await logCallToChat(io, userSockets, callerId, receiverId, callType, status, Math.round(duration));
      }

      emitToUser(targetUserId, 'call_ended', {
        callId,
        fromUserId: userId,
        duration: Math.round(duration)
      });
    } catch (err) {
      console.error('[Call] end_call error:', err);
    }
  });

  // 6. ON DISCONNECT CLEANUP
  socket.on('disconnect', async () => {
    if (activeCalls.has(userId)) {
      const callInfo = activeCalls.get(userId);
      if (callInfo.timeoutId) clearTimeout(callInfo.timeoutId);
      const peerId = callInfo.peerId;
      const callId = callInfo.callId;

      activeCalls.delete(userId);
      activeCalls.delete(peerId);

      try {
        await pool.query(
          `UPDATE calls SET ended_at = NOW() WHERE id = ? AND ended_at IS NULL`,
          [callId]
        );
      } catch (e) {
        // ignore
      }

      emitToUser(peerId, 'call_ended', {
        callId,
        fromUserId: userId,
        reason: 'Peer disconnected'
      });
    }
  });
}

module.exports = { initCallSocket, activeCalls };
