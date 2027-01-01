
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

                (SELECT COUNT(*)::int
                 FROM subscription_payments
                 WHERE status = 'pending'
                ) AS pending_payments,

                (SELECT COALESCE(SUM(amount), 0)
                 FROM subscription_payments
                 WHERE status = 'approved'
                   AND paid_at >= DATE_TRUNC('month', NOW())
                   AND paid_at < DATE_TRUNC('month', NOW()) + INTERVAL '1 month'
                ) AS monthly_revenue,

                (SELECT COALESCE(SUM(amount), 0)
                 FROM subscription_payments
                 WHERE status = 'approved'
                ) AS total_revenue
        `);

        // ======================================
        // TODOS OS CLIENTES
        // ======================================

        const clientsQuery = await pool.query(`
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

                latest_payment.last_payment_date,
                latest_payment.last_payment_amount,
                latest_payment.last_payment_status,

                CASE
                    WHEN s.status = 'active'
                         AND s.expires_at IS NOT NULL
                         AND s.expires_at <= NOW()
                    THEN 'expired'

                    WHEN s.status = 'active'
                    THEN 'active'

                    WHEN s.status = 'pending'
                    THEN 'pending'

                    ELSE 'none'
                END AS display_status,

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
                SELECT
                    sub.plan,
                    sub.price,
                    sub.status,
                    sub.started_at,
                    sub.expires_at
                FROM subscriptions sub
                WHERE sub.user_id = u.id
                ORDER BY
                    sub.started_at DESC NULLS LAST,
                    sub.expires_at DESC NULLS LAST
                LIMIT 1
            ) s ON TRUE

            LEFT JOIN LATERAL (
                SELECT
                    p.paid_at AS last_payment_date,
                    p.amount AS last_payment_amount,
                    p.status AS last_payment_status
                FROM subscription_payments p
                WHERE p.user_id = u.id
                  AND p.status = 'approved'
                ORDER BY
                    p.paid_at DESC NULLS LAST,
                    p.created_at DESC
                LIMIT 1
            ) latest_payment ON TRUE

            ORDER BY u.created_at DESC
        `);

        // ======================================
        // ATIVIDADES RECENTES
        // ======================================

        const activityQuery = await pool.query(`
            SELECT *
            FROM (
                SELECT
                    'registration' AS type,
                    u.name,
                    u.email,
                    'Novo cliente cadastrado' AS description,
                    u.created_at AS activity_date
                FROM users u

                UNION ALL

                SELECT
                    'payment' AS type,
                    u.name,
                    u.email,
                    CASE
                        WHEN p.status = 'approved'
                            THEN 'Pagamento confirmado'
                        WHEN p.status = 'pending'
                            THEN 'Pagamento pendente'
                        ELSE 'Pagamento: ' || p.status
                    END AS description,
                    COALESCE(p.paid_at, p.created_at) AS activity_date
                FROM subscription_payments p
                JOIN users u ON u.id = p.user_id
            ) AS activities

            ORDER BY activity_date DESC
            LIMIT 20
        `);

        return res.json({
            success: true,
            stats: statsQuery.rows[0],
            clients: clientsQuery.rows,
            activities: activityQuery.rows
        });

    } catch (error) {
        console.error("Erro no painel administrativo:", error);

        return res.status(500).json({
            error: "Não foi possível carregar o painel administrativo."
        });
    }
});

// ======================================
// DETALHES DO CLIENTE
// ======================================

router.get("/clients/:id", async (req, res) => {
    try {
        const clientQuery = await pool.query(`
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

                latest_payment.last_payment_date,
                latest_payment.last_payment_amount,
                latest_payment.last_payment_status,

                CASE
                    WHEN s.status = 'active'
                         AND s.expires_at IS NOT NULL
                         AND s.expires_at <= NOW()
                    THEN 'expired'

                    WHEN s.status = 'active'
                    THEN 'active'

                    WHEN s.status = 'pending'
                    THEN 'pending'

                    ELSE 'none'
                END AS display_status,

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
                SELECT
                    sub.plan,
                    sub.price,
                    sub.status,
                    sub.started_at,
                    sub.expires_at
                FROM subscriptions sub
                WHERE sub.user_id = u.id
                ORDER BY
                    sub.started_at DESC NULLS LAST,
                    sub.expires_at DESC NULLS LAST
                LIMIT 1
            ) s ON TRUE

            LEFT JOIN LATERAL (
                SELECT
                    p.paid_at AS last_payment_date,
                    p.amount AS last_payment_amount,
                    p.status AS last_payment_status
                FROM subscription_payments p
                WHERE p.user_id = u.id
                  AND p.status = 'approved'
                ORDER BY
                    p.paid_at DESC NULLS LAST,
                    p.created_at DESC
                LIMIT 1
            ) latest_payment ON TRUE

            WHERE u.id = $1
        `, [req.params.id]);

        if (clientQuery.rows.length === 0) {
            return res.status(404).json({
                error: "Cliente não encontrado."
            });
        }

        // ======================================
        // HISTÓRICO DE PAGAMENTOS
        // ======================================

        const paymentsQuery = await pool.query(`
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

        return res.json({
            success: true,
            client: clientQuery.rows[0],
            payments: paymentsQuery.rows
        });

    } catch (error) {
        console.error("Erro ao consultar cliente:", error);

        return res.status(500).json({
            error: "Erro ao consultar cliente."
        });
    }
});


module.exports = router;
