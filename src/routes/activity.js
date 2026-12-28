
const express = require("express");
const router = express.Router();

const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");

router.post("/heartbeat", authMiddleware, async (req, res) => {
    try {
        await pool.query(
            "UPDATE users SET last_seen_at = NOW() WHERE id = $1",
            [req.userId]
        );

        return res.json({ success: true });

    } catch (error) {
        console.error("Erro ao atualizar atividade:", error);

        return res.status(500).json({
            error: "Não foi possível atualizar a atividade."
        });
    }
});

module.exports = router;
