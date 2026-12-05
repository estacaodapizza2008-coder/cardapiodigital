const express = require('express');
const router = express.Router();
const pushController = require('../controllers/pushController');
const { limitarStatusPedido } = require('../middleware/limitadores');

router.get('/chave', pushController.chavePublica);
router.post('/inscrever/:id', limitarStatusPedido, pushController.inscrever);

module.exports = router;
