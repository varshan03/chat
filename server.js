const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const dotenv = require('dotenv');
const path = require('path');
const fs = require('fs');

dotenv.config();

const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes');
const messageRoutes = require('./routes/messageRoutes');
const uploadRoutes = require('./routes/uploadRoutes');
const callRoutes = require('./routes/callRoutes');
const pool = require('./config/db');
const { initSocket } = require('./socket');
const { startDailyCleanupScheduler } = require('./jobs/dailyCleanup');

const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 5000;
const CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:3000';

// Setup Socket.IO with CORS and faster heartbeat for accurate online/offline presence
const io = new Server(server, {
  pingInterval: 10000,
  pingTimeout: 10000,
  cors: {
    origin: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    credentials: true
  }
});

// Middleware
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Ensure uploads folder exists
const uploadsPath = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsPath)) {
  fs.mkdirSync(uploadsPath, { recursive: true });
}

// Serve uploaded files statically
app.use('/uploads', express.static(uploadsPath));

// Root status endpoint
app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Chat App Backend Server is running.',
    health: '/api/health'
  });
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/calls', callRoutes);

// Health check endpoint (includes live DB check)
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.status(200).json({
      status: 'ok',
      database: 'connected',
      timestamp: new Date()
    });
  } catch (err) {
    res.status(503).json({
      status: 'error',
      database: 'disconnected',
      code: err.code || 'DB_ERROR',
      hint:
        !process.env.DB_HOST
          ? 'DB_HOST environment variable is not set (falling back to localhost).'
          : 'Check DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, and DB_NAME.',
      timestamp: new Date()
    });
  }
});

// Initialize Socket.IO events
initSocket(io);
app.set('io', io);

// Start automatic daily cleanup for old chats & call history
startDailyCleanupScheduler();

// Global Error Handler
app.use((err, req, res, next) => {
  console.error('[Server Error]', err);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Internal Server Error'
  });
});

// Start server
server.listen(PORT, () => {
  console.log(`=================================================`);
  console.log(`  Chat App Backend Server running on port ${PORT}`);
  console.log(`  HTTP: http://localhost:${PORT}`);
  console.log(`  Socket.IO: Ready for real-time connections`);
  console.log(`=================================================`);
});
