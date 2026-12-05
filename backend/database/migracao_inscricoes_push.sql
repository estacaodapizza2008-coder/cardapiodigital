-- Avisos (push) do pedido no celular do cliente, mesmo com o site fechado.
-- Rode UMA vez no banco (TiDB/MySQL).
CREATE TABLE IF NOT EXISTS inscricoes_push (
    id INT AUTO_INCREMENT PRIMARY KEY,
    pedido_id INT NOT NULL,
    endpoint VARCHAR(512) NOT NULL,
    p256dh VARCHAR(128) NOT NULL,
    auth VARCHAR(64) NOT NULL,
    criado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_inscricoes_push_endpoint (endpoint),
    KEY idx_inscricoes_push_pedido (pedido_id)
);
