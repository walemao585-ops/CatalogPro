
const express = require("express");
const router = express.Router();

const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");

// Listar pedidos das lojas do usuário
router.get("/:storeId", authMiddleware, async (req, res) => {
    try {
        const { storeId } = req.params;

        const store = await pool.query(
            `SELECT id FROM stores
             WHERE id = $1 AND user_id = $2`,
            [storeId, req.userId]
        );

        if (!store.rows.length) {
            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        const result = await pool.query(
            `SELECT
                id,
                product_id,
                customer_discord_id,
                customer_username,
                product_name,
                price,
                status,
                created_at
             FROM orders
             WHERE store_id = $1
             ORDER BY created_at DESC`,
            [storeId]
        );

        res.json(result.rows);

    } catch (error) {
        console.error("Erro ao buscar pedidos:", error);

        res.status(500).json({
            error: "Erro ao buscar pedidos."
        });
    }
});

module.exports = router;
