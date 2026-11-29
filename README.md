# Real-Time Chat & Calling Backend Server

Production-quality backend server for a real-time messaging application (similar to WhatsApp and Telegram) built with Node.js, Express, Socket.IO, MySQL, and WebSockets.

---

## 🚀 Features

- **Authentication**: JWT token authentication with bcrypt password hashing
- **Real-Time Messaging**: Instant 1-to-1 messaging powered by Socket.IO
- **Message Status Delivery**: Sent (`✓`), Delivered (`✓✓`), and Seen (`✓✓` blue) ticks
- **Typing Indicators**: Real-time `typing` and `stop_typing` event dispatch
- **Media & File Attachments**: Image, voice note, and document uploads via Multer
- **WebRTC Signaling**: Peer-to-peer Voice Calling & Video Calling signaling engine
- **Call History**: Call logs table with duration, call type, and status tracking
- **MySQL Database**: Supports both local MySQL and Cloud databases (e.g., Clever Cloud)

---

## 🛠️ Tech Stack

- **Runtime**: Node.js
- **Framework**: Express.js
- **Real-Time Engine**: Socket.IO
- **Database**: MySQL (using `mysql2` connection pool)
- **Security**: JSON Web Tokens (`jsonwebtoken`), `bcryptjs`, `cors`, `dotenv`
- **File Handling**: `multer`

---

## 📦 Getting Started

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```

Configure your MySQL connection parameters in `.env`:
```env
PORT=5000
DB_HOST=your-mysql-host
DB_USER=your-mysql-user
DB_PASSWORD=your-mysql-password
DB_NAME=your-database-name
DB_PORT=3306
JWT_SECRET=your_jwt_secret_key_here
CLIENT_URL=http://localhost:3000
```

### 3. Initialize Database & Seed Demo Users
Run the automated migration and seed script:
```bash
npm run seed
```
This automatically sets up all required tables (`users`, `conversations`, `messages`, `calls`) and seeds demo accounts:
- **User 1**: `chin` (Password: `123`)
- **User 2**: `varshan` (Password: `123`)

### 4. Start Server
Development mode:
```bash
npm run dev
```
Production mode:
```bash
npm start
```

---

## 📡 API Endpoints

| Method | Endpoint | Description | Auth Required |
|---|---|---|---|
| `POST` | `/api/auth/login` | Log in user with username & password | No |
| `GET` | `/api/auth/me` | Fetch currently logged-in user profile | Yes |
| `GET` | `/api/users` | List contacts with unread badges & online status | Yes |
| `PUT` | `/api/users/profile` | Update profile photo, display name, and about status | Yes |
| `GET` | `/api/messages/:userId` | Get paginated message history with a contact | Yes |
| `POST` | `/api/upload` | Upload image, audio, or document | Yes |
| `DELETE` | `/api/messages/:id` | Delete message (for me / for everyone) | Yes |
| `GET` | `/api/calls` | Get recent voice/video call history | Yes |

---

## ⚡ Socket.IO Events

### Chat Events
- `send_message` -> `receive_message`
- `typing` -> `user_typing`
- `stop_typing` -> `user_stop_typing`
- `message_delivered` -> `message_status_updated`
- `message_seen` -> `message_status_updated`
- `user_online` / `user_offline`

### WebRTC Call Signaling Events
- `call_user`: Initiate voice or video call offer
- `incoming_call`: Delivered to callee with caller info and SDP offer
- `answer_call`: SDP answer from receiver back to caller
- `ice_candidate`: Relay ICE candidates between peers
- `reject_call`: Callee declined call
- `end_call`: Either user ended call
- `call_busy`: Callee is already in another call
- `call_unavailable`: Callee is offline
