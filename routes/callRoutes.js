const express = require('express');
const router = express.Router();
const callController = require('../controllers/callController');
const { authMiddleware } = require('../middleware/auth');

router.get('/', authMiddleware, callController.getCalls);
router.delete('/clear', authMiddleware, callController.clearCalls);

module.exports = router;
