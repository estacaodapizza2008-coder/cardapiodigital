const express = require('express');
const router = express.Router();
const agenteController = require('../controllers/agenteController');
const autenticar = require('../middleware/autenticacao');
const { autorizarNiveis } = require('../middleware/autenticacao');
const { limitarAgente } = require('../middleware/limitadores');

// Só admin. Limite por usuário/IP: cada mensagem custa uso da chave do Gemini.
router.post('/mensagem', autenticar, autorizarNiveis('admin'), limitarAgente, agenteController.mensagem);
router.post('/confirmar', autenticar, autorizarNiveis('admin'), agenteController.confirmar);
router.post('/descartar', autenticar, autorizarNiveis('admin'), agenteController.descartar);

module.exports = router;
