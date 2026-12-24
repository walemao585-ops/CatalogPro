const express = require("express");
const router = express.Router();

const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");
const adminMiddleware = require("../middleware/adminMiddleware");

// Todas as rotas exigem autenticação e acesso administrativo
router.use(authMiddleware, adminMiddleware);

// ======================================
// DASHBOARD ADMINISTRATIVO
// ======================================

router.get("/dashboard", async (req, res) => {
    try {
        const statsQuery = await pool.query(`
            SELECT
                COUNT(*)::int AS total_clients,

                COUNT(*) FILTER (
                    WHERE s.status = 'active'
                    AND (
                        s.expires_at IS NULL
                        OR s.expires_at > NOW()
                    )
                )::int AS active_subscriptions,

                COUNT(*) FILTER (
                    WHERE s.status = 'pending'
                )::int AS pending_subscriptions,

                COUNT(*) FILTER (
                    WHERE s.status = 'active'
                    AND s.expires_at <= NOW()
                )::int AS expired_subscriptions

            FROM users u
            LEFT JOIN subscriptions s
                ON s.user_id = u.id
        `);

        const clientsQuery = await pool.query(`
            SELECT
                u.id,
                u.name,
                u.email,
                u.created_at AS registered_at,
                s.plan,
                s.price,
                s.status AS subscription_status,
                s.started_at,
                s.expires_at,

                CASE
                    WHEN s.status = 'active'
                         AND s.expires_at IS NOT NULL
                    THEN GREATEST(
                        0,
                        CEIL(
                            EXTRACT(
                                EPOCH FROM (s.expires_at - NOW())
                            ) / 86400
                        )
                    )::int

                    WHEN s.status = 'active'
                         AND s.expires_at IS NULL
                    THEN NULL

                    ELSE 0
                END AS days_remaining

            FROM users u
            LEFT JOIN subscriptions s
                ON s.user_id = u.id

            ORDER BY u.created_at DESC
        `);

        return res.json({
            success: true,
            stats: statsQuery.rows[0],
            clients: clientsQuery.rows
        });

    } catch (error) {
        console.error("Erro no painel administrativo:", error);

        return res.status(500).json({
            error: "Não foi possível carregar o painel administrativo."
        });
    }
});

// ======================================
// DETALHES DE UM CLIENTE
// ======================================

router.get("/clients/:id", async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT
                u.id,
                u.name,
                u.email,
                u.created_at AS registered_at,
                s.plan,
                s.price,
                s.status AS subscription_status,
                s.started_at,
                s.expires_at,
                s.mp_payment_id

            FROM users u
            LEFT JOIN subscriptions s
                ON s.user_id = u.id

            WHERE u.id = $1
        `, [req.params.id]);

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: "Cliente não encontrado."
            });
        }

        return res.json({
            success: true,
            client: result.rows[0]
        });

    } catch (error) {
        console.error("Erro ao consultar cliente:", error);

        return res.status(500).json({
            error: "Erro ao consultar cliente."
        });
    }
});

module.exports = router;