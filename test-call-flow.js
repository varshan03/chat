const { io } = require('../frontend/node_modules/socket.io-client');

const API_BASE = 'http://localhost:5000/api';
const SOCKET_BASE = 'http://localhost:5000';

async function runComprehensiveCallTests() {
  console.log('========================================================');
  console.log('   FULL WEBRTC SCENARIOS ACCEPTANCE TEST SUITE');
  console.log('========================================================\n');

  let chinSocket, varshanSocket;

  try {
    // 1. Authenticate Chin and Varshan
    console.log('[1/10] Authenticating Chin & Varshan...');
    const chinRes = await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'chin', password: '123' })
    });
    const chinData = await chinRes.json();
    const chinToken = chinData.token;
    const chinUser = chinData.user;

    const varshanRes = await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'varshan', password: '123' })
    });
    const varshanData = await varshanRes.json();
    const varshanToken = varshanData.token;
    const varshanUser = varshanData.user;
    console.log('       Tokens obtained for Chin (ID:', chinUser.id, ') and Varshan (ID:', varshanUser.id, ') ✓');

    // 2. Connect Sockets
    console.log('\n[2/10] Connecting Sockets...');
    chinSocket = io(SOCKET_BASE, { auth: { token: chinToken }, transports: ['websocket'] });
    varshanSocket = io(SOCKET_BASE, { auth: { token: varshanToken }, transports: ['websocket'] });

    await Promise.all([
      new Promise((res) => chinSocket.on('connect', res)),
      new Promise((res) => varshanSocket.on('connect', res))
    ]);
    await new Promise((r) => setTimeout(r, 200));
    console.log('       Both sockets connected and registered ✓');

    // 3. Initiate Video Call (call_user: Chin -> Varshan)
    console.log('\n[3/10] Testing call_user: Chin calls Varshan with Video...');
    const dummyOffer = { type: 'offer', sdp: 'v=0\r\no=dummy 1 1 IN IP4 127.0.0.1\r\ns=DummyVideoSession\r\n' };

    const incomingPromise = new Promise((resolve) => {
      varshanSocket.once('incoming_call', (data) => {
        console.log('       Varshan received incoming_call from:', data.caller.display_name);
        console.log('       Call type:', data.callType, '| Call ID:', data.callId, '✓');
        resolve(data);
      });
    });

    chinSocket.emit(
      'call_user',
      { toUserId: varshanUser.id, callType: 'video', offer: dummyOffer },
      (ack) => {
        console.log('       Chin call_user acknowledgment:', ack.success ? 'SUCCESS ✓' : 'FAILED');
      }
    );

    const incomingData = await incomingPromise;

    // 4. Test ICE Candidate Relay
    console.log('\n[4/10] Testing ICE Candidate Relay...');
    const candidatePromise = new Promise((resolve) => {
      varshanSocket.once('ice_candidate', (data) => {
        console.log('       Varshan received ICE candidate from user ID:', data.fromUserId, '✓');
        resolve();
      });
    });

    chinSocket.emit('ice_candidate', {
      toUserId: varshanUser.id,
      candidate: { candidate: 'candidate:dummy_candidate_val', sdpMid: '0' }
    });
    await candidatePromise;

    // 5. Test answer_call: Varshan accepts video call
    console.log('\n[5/10] Testing answer_call: Varshan accepts call...');
    const dummyAnswer = { type: 'answer', sdp: 'v=0\r\no=dummy 2 2 IN IP4 127.0.0.1\r\ns=DummyAnswer\r\n' };

    const answerPromise = new Promise((resolve) => {
      chinSocket.once('call_answered', (data) => {
        console.log('       Chin received call_answered with answer SDP ✓');
        resolve(data);
      });
    });

    varshanSocket.emit('answer_call', {
      toUserId: chinUser.id,
      callId: incomingData.callId,
      answer: dummyAnswer
    });
    await answerPromise;

    // 6. Test Call Busy: While call is active, verify busy signal
    console.log('\n[6/10] Testing call_busy: Verify busy rejection while on an active call...');
    const busyPromise = new Promise((resolve) => {
      chinSocket.once('call_busy', (data) => {
        console.log('       Received call_busy signal:', `"${data.reason}"`, '✓');
        resolve();
      });
    });
    // Try placing a concurrent call to Varshan while already connected
    chinSocket.emit('call_user', { toUserId: varshanUser.id, callType: 'voice', offer: dummyOffer });
    await busyPromise;

    // 7. Test end_call: Terminate call
    console.log('\n[7/10] Testing end_call: Ending call and persisting duration...');
    const endPromise = new Promise((resolve) => {
      chinSocket.once('call_ended', (data) => {
        console.log('       Chin received call_ended event (Duration:', data.duration, 'sec) ✓');
        resolve();
      });
    });

    varshanSocket.emit('end_call', {
      toUserId: chinUser.id,
      callId: incomingData.callId,
      duration: 145
    });
    await endPromise;

    // 8. Test Call Rejection (Chin calls Varshan -> Varshan rejects)
    console.log('\n[8/10] Testing reject_call: Chin calls Varshan, Varshan declines...');
    const rejectIncomingPromise = new Promise((resolve) => {
      varshanSocket.once('incoming_call', (data) => resolve(data));
    });

    chinSocket.emit('call_user', { toUserId: varshanUser.id, callType: 'voice', offer: dummyOffer });
    const callToReject = await rejectIncomingPromise;

    const rejectPromise = new Promise((resolve) => {
      chinSocket.once('call_rejected', (data) => {
        console.log('       Chin received call_rejected signal ✓');
        resolve();
      });
    });

    varshanSocket.emit('reject_call', {
      toUserId: chinUser.id,
      callId: callToReject.callId
    });
    await rejectPromise;

    // 9. Test call_unavailable: Call an offline/non-existent user ID
    console.log('\n[9/10] Testing call_unavailable for offline target...');
    const unavailablePromise = new Promise((resolve) => {
      chinSocket.once('call_unavailable', (data) => {
        console.log('       Chin received call_unavailable:', `"${data.reason}"`, '✓');
        resolve();
      });
    });

    chinSocket.emit('call_user', { toUserId: 9999, callType: 'voice', offer: dummyOffer });
    await unavailablePromise;

    // 10. Verify GET /api/calls history and In-Chat messages
    console.log('\n[10/10] Verifying Call History & In-Chat Messages in database...');
    const callsRes = await fetch(`${API_BASE}/calls`, {
      headers: { Authorization: `Bearer ${chinToken}` }
    });
    const callsData = await callsRes.json();
    console.log('        Call records retrieved:', callsData.calls.length, 'records.');
    console.log('        Latest call:', callsData.calls[0].call_type, '| Status:', callsData.calls[0].status, '✓');

    const msgRes = await fetch(`${API_BASE}/messages/${varshanUser.id}?limit=3`, {
      headers: { Authorization: `Bearer ${chinToken}` }
    });
    const msgData = await msgRes.json();
    const lastMsg = msgData.messages[msgData.messages.length - 1];
    console.log('        Latest in-chat call message:', `"${lastMsg.content}"`, '✓');

    chinSocket.disconnect();
    varshanSocket.disconnect();

    console.log('\n========================================================');
    console.log('   ALL 10 WEBRTC CALL SCENARIOS PASSED FLAWLESSLY! 🚀');
    console.log('========================================================\n');
    process.exit(0);
  } catch (err) {
    console.error('Test failed:', err);
    if (chinSocket) chinSocket.disconnect();
    if (varshanSocket) varshanSocket.disconnect();
    process.exit(1);
  }
}

runComprehensiveCallTests();
