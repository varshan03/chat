const express = require('express');
const router = express.Router();
const { upload, handleUpload } = require('../controllers/uploadController');
const { authMiddleware } = require('../middleware/auth');

router.post('/', authMiddleware, upload.single('file'), handleUpload);

module.exports = router;
