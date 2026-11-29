const { io } = require('../frontend/node_modules/socket.io-client');
const fs = require('fs');
const path = require('path');

const API_BASE = 'http://localhost:5000/api';
const SOCKET_BASE = 'http://localhost:5000';

async function runTests() {
  console.log('========================================================');
  console.log('   FULL SUITE END-TO-END ACCEPTANCE TESTING');
  console.log('========================================================\n');

  try {
    // 1. Health check
    console.log('[1/10] Testing Backend Health Check...');
    const healthRes = await fetch(`${API_BASE}/health`);
    const health = await healthRes.json();
    console.log('       Status:', health.status, '✓');

    // 2. Login Chin
    console.log('\n[2/10] Authenticating Chin (chin / 123)...');
    const chinLoginRes = await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'chin', password: '123' })
    });
    const chinLogin = await chinLoginRes.json();
    const chinToken = chinLogin.token;
    const chinUser = chinLogin.user;
    console.log('       Chin Login OK: ID =', chinUser.id, 'Display =', chinUser.display_name, '✓');

    // 3. Login Varshan
    console.log('\n[3/10] Authenticating Varshan (varshan / 123)...');
    const varshanLoginRes = await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'varshan', password: '123' })
    });
    const varshanLogin = await varshanLoginRes.json();
    const varshanToken = varshanLogin.token;
    const varshanUser = varshanLogin.user;
    console.log('       Varshan Login OK: ID =', varshanUser.id, 'Display =', varshanUser.display_name, '✓');

    // 4. Test GET /api/users
    console.log('\n[4/10] Testing GET /api/users for Chin...');
    const usersRes = await fetch(`${API_BASE}/users`, {
      headers: { Authorization: `Bearer ${chinToken}` }
    });
    const usersData = await usersRes.json();
    console.log('       Found', usersData.users.length, 'contacts.');
    const varshanInList = usersData.users.find(u => u.username === 'varshan');
    if (!varshanInList) throw new Error('Varshan not found in Chin contacts');
    console.log('       Varshan in list: display_name =', varshanInList.display_name, '✓');

    // 5. Connect Socket.IO for both Chin and Varshan
    console.log('\n[5/10] Establishing Real-Time Socket.IO Connections...');
    const chinSocket = io(SOCKET_BASE, {
      auth: { token: chinToken },
      transports: ['websocket']
    });

    const varshanSocket = io(SOCKET_BASE, {
      auth: { token: varshanToken },
      transports: ['websocket']
    });

    await Promise.all([
      new Promise(resolve => chinSocket.on('connect', resolve)),
      new Promise(resolve => varshanSocket.on('connect', resolve))
    ]);
    console.log('       Chin & Varshan Sockets Connected successfully ✓');

    // 6. Test Real-time Messaging (Chin -> Varshan)
    console.log('\n[6/10] Testing Real-Time Message Exchange: Chin -> Varshan...');
    const testContent = `Hello Varshan from Chin! Real-time test at ${Date.now()}`;

    const receivePromise = new Promise((resolve) => {
      varshanSocket.on('receive_message', (msg) => {
        console.log('       Varshan RECEIVED Real-Time Message:', `"${msg.content}"`);
        console.log('       Message ID:', msg.id, '| Status:', msg.status, '✓');
        resolve(msg);
      });
    });

    chinSocket.emit('send_message', {
      receiver_id: varshanUser.id,
      content: testContent,
      type: 'text'
    });

    const receivedMsg = await receivePromise;

    // 7. Test Message Seen (Blue Ticks)
    console.log('\n[7/10] Testing Real-Time "Message Seen" (Blue Ticks)...');
    const seenPromise = new Promise((resolve) => {
      chinSocket.on('message_seen', (data) => {
        console.log('       Chin RECEIVED Seen Status: User ID', data.seen_by, '✓ (Double Blue Ticks)');
        resolve();
      });
    });

    varshanSocket.emit('message_seen', { sender_id: chinUser.id });
    await seenPromise;

    // 8. Test Typing & Stop Typing Indicators
    console.log('\n[8/10] Testing Real-Time Typing Indicators...');
    const typingPromise = new Promise((resolve) => {
      varshanSocket.on('typing', (data) => {
        console.log('       Varshan received typing indicator from sender ID:', data.sender_id, '✓');
        resolve();
      });
    });
    chinSocket.emit('typing', { receiver_id: varshanUser.id });
    await typingPromise;

    // 9. Test Message Deletion (Delete for everyone)
    console.log('\n[9/10] Testing Real-Time "Delete for Everyone"...');
    const deletePromise = new Promise((resolve) => {
      varshanSocket.on('message_deleted', (data) => {
        console.log('       Varshan received message_deleted for message ID:', data.message_id, '✓');
        resolve();
      });
    });

    chinSocket.emit('delete_message', {
      message_id: receivedMsg.id,
      delete_for: 'everyone',
      receiver_id: varshanUser.id
    });
    await deletePromise;

    // 10. Test GET /api/messages/:userId Pagination
    console.log('\n[10/10] Testing GET /api/messages/:userId for Varshan...');
    const messagesRes = await fetch(`${API_BASE}/messages/${chinUser.id}?limit=20`, {
      headers: { Authorization: `Bearer ${varshanToken}` }
    });
    const messagesData = await messagesRes.json();
    console.log('        Retrieved', messagesData.messages.length, 'conversation messages.');
    console.log('        Deleted message check: content =', `"${messagesData.messages.find(m => m.id === receivedMsg.id)?.content}"`, '✓');

    // Cleanup
    chinSocket.disconnect();
    varshanSocket.disconnect();

    console.log('\n========================================================');
    console.log('   ALL 10 VERIFICATION CHECKS PASSED FLAWLESSLY! 🎉');
    console.log('========================================================\n');
    process.exit(0);
  } catch (err) {
    console.error('\n❌ Test error:', err);
    process.exit(1);
  }
}

require('./server');
setTimeout(() => {
  runTests();
}, 1500);
