const pool = require('../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../middleware/auth');

// POST /api/auth/login
exports.login = async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({ success: false, message: 'Username and password are required.' });
    }

    const [rows] = await pool.query(
      'SELECT id, username, password_hash, display_name, avatar, about, is_online, last_seen FROM users WHERE username = ?',
      [username.trim().toLowerCase()]
    );

    if (rows.length === 0) {
      return res.status(401).json({ success: false, message: 'Invalid username or password.' });
    }

    const user = rows[0];
    const isMatch = await bcrypt.compare(password, user.password_hash);

    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Invalid username or password.' });
    }

    // Set online without blocking the login response
    pool
      .query('UPDATE users SET is_online = TRUE, last_seen = NOW() WHERE id = ?', [user.id])
      .catch((err) => console.error('Online status update error:', err.message));

    const token = jwt.sign(
      { id: user.id, username: user.username, display_name: user.display_name },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    return res.status(200).json({
      success: true,
      message: 'Login successful',
      token,
      user: {
        id: user.id,
        username: user.username,
        display_name: user.display_name,
        avatar: user.avatar,
        about: user.about,
        is_online: true,
        last_seen: new Date()
      }
    });
  } catch (error) {
    console.error('Login error:', error.code || error.message, error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error during login.',
      errorCode: error.code || undefined
    });
  }
};

// GET /api/auth/me (auto-login check)
exports.getMe = async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, username, display_name, avatar, about, is_online, last_seen, created_at FROM users WHERE id = ?',
      [req.user.id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    return res.status(200).json({
      success: true,
      user: rows[0]
    });
  } catch (error) {
    console.error('Get me error:', error);
    return res.status(500).json({ success: false, message: 'Internal server error.' });
  }
};

// POST /api/auth/logout
exports.logout = async (req, res) => {
  try {
    if (req.user && req.user.id) {
      await pool.query('UPDATE users SET is_online = FALSE, last_seen = NOW() WHERE id = ?', [req.user.id]);
    }
    return res.status(200).json({ success: true, message: 'Logged out successfully.' });
  } catch (error) {
    console.error('Logout error:', error);
    return res.status(500).json({ success: false, message: 'Internal server error during logout.' });
  }
};
