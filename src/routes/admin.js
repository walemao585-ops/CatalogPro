
const express = require("express");
const router = express.Router();

const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");
const adminMiddleware = require("../middleware/adminMiddleware");

router.use(authMiddleware, adminMiddleware);

// ======================================
// DASHBOARD ADMINISTRATIVO
// ======================================

router.get("/dashboard", async (req, res) => {
    try {
        const statsQuery = await pool.query(`
            SELECT
                (SELECT COUNT(*)::int
                 FROM users) AS total_clients,

                (SELECT COUNT(*)::int
                 FROM users
                 WHERE last_seen_at >= NOW() - INTERVAL '5 minutes'
                ) AS online_users,

                (SELECT COUNT(*)::int
                 FROM subscriptions
                 WHERE status = 'active'
                   AND (expires_at IS NULL OR expires_at > NOW())
                ) AS active_subscriptions,

                (SELECT COUNT(*)::int
                 FROM subscriptions
                 WHERE status = 'pending'
                ) AS pending_subscriptions,

                (SELECT COUNT(*)::int
                 FROM subscriptions
                 WHERE status = 'active'
                   AND expires_at IS NOT NULL
                   AND expires_at <= NOW()
                ) AS expired_subscriptions,

                (SELECT COALESCE(SUM(amount), 0)::numeric(12,2)
                 FROM subscription_payments
                 WHERE status = 'approved'
                   AND paid_at >= date_trunc('month', NOW())
                   AND paid_at < date_trunc('month', NOW()) + INTERVAL '1 month'
                ) AS monthly_revenue,

                (SELECT COALESCE(SUM(amount), 0)::numeric(12,2)
                 FROM subscription_payments
                 WHERE status = 'approved'
                ) AS total_revenue
        `);

        const clientsQuery = await pool.query(`
            SELECT
                u.id,
                u.name,
                u.email,
                u.created_at AS registered_at,
                u.last_seen_at,
                (u.last_seen_at >= NOW() - INTERVAL '5 minutes') AS is_online,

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
                            EXTRACT(EPOCH FROM (s.expires_at - NOW()))
                            / 86400
                        )
                    )::int

                    WHEN s.status = 'active'
                         AND s.expires_at IS NULL
                    THEN NULL

                    ELSE 0
                END AS days_remaining

            FROM users u

            LEFT JOIN LATERAL (
                SELECT *
                FROM subscriptions
                WHERE user_id = u.id
                ORDER BY created_at DESC
                LIMIT 1
            ) s ON TRUE

            ORDER BY u.created_at DESC
        `);

        const activityQuery = await pool.query(`
            SELECT *
            FROM (
                SELECT
                    'registration' AS event_type,
                    u.name AS client_name,
                    u.email AS client_email,
                    'Novo cadastro no CatalogPro' AS description,
                    u.created_at AS created_at
                FROM users u

                UNION ALL

                SELECT
                    a.event_type,
                    u.name AS client_name,
                    u.email AS client_email,
                    a.description,
                    a.created_at
                FROM admin_activity_logs a
                LEFT JOIN users u ON u.id = a.user_id
            ) activity

            ORDER BY created_at DESC
            LIMIT 20
        `);

        return res.json({
            success: true,
            stats: statsQuery.rows[0],
            clients: clientsQuery.rows,
            recent_activity: activityQuery.rows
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
                u.last_seen_at,

                s.plan,
                s.price,
                s.status AS subscription_status,
                s.started_at,
                s.expires_at,
                s.mp_payment_id

            FROM users u

            LEFT JOIN LATERAL (
                SELECT *
                FROM subscriptions
                WHERE user_id = u.id
                ORDER BY created_at DESC
                LIMIT 1
            ) s ON TRUE

            WHERE u.id = $1
        `, [req.params.id]);

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: "Cliente não encontrado."
            });
        }

        const payments = await pool.query(`
            SELECT
                mp_payment_id,
                amount,
                currency,
                status,
                paid_at,
                created_at
            FROM subscription_payments
            WHERE user_id = $1
            ORDER BY created_at DESC
        `, [req.params.id]);

        const activities = await pool.query(`
            SELECT event_type, description, created_at
            FROM admin_activity_logs
            WHERE user_id = $1
            ORDER BY created_at DESC
            LIMIT 30
        `, [req.params.id]);

        return res.json({
            success: true,
            client: result.rows[0],
            payments: payments.rows,
            activities: activities.rows
        });

    } catch (error) {
        console.error("Erro ao consultar cliente:", error);

        return res.status(500).json({
            error: "Erro ao consultar cliente."
        });
    }
});

module.exports = router;
