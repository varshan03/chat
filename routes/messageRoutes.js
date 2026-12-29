const express = require('express');
const router = express.Router();
const messageController = require('../controllers/messageController');
const { authMiddleware } = require('../middleware/auth');

router.get('/:userId', authMiddleware, messageController.getMessages);
router.post('/', authMiddleware, messageController.sendMessage);
router.put('/disappear/:userId', authMiddleware, messageController.setDisappearTimer);
router.delete('/clear/:userId', authMiddleware, messageController.clearChat);
router.post('/:id/react', authMiddleware, messageController.reactMessage);
router.put('/:id', authMiddleware, messageController.editMessage);
router.delete('/:id', authMiddleware, messageController.deleteMessage);
router.post('/seen/:senderId', authMiddleware, messageController.markSeen);

module.exports = router;
