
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


// ======================================
// SOLICITAÇÕES DE RECUPERAÇÃO DE SENHA
// ======================================

// Listar solicitações
router.get("/recovery-requests", async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT
                r.id,
                r.email,
                r.status,
                r.created_at,
                r.reviewed_at,
                r.user_id,
                u.name AS user_name
            FROM password_recovery_requests r
            LEFT JOIN users u ON u.id = r.user_id
            ORDER BY
                CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END,
                r.created_at DESC
            LIMIT 100
        `);

        return res.json({
            success: true,
            requests: result.rows
        });

    } catch (error) {
        console.error("Erro ao listar solicitações:", error);

        return res.status(500).json({
            error: "Não foi possível carregar as solicitações."
        });
    }
});

// Aprovar solicitação e gerar link temporário
router.post("/recovery-requests/:id/approve", async (req, res) => {
    const client = await pool.connect();
    let transactionStarted = false;

    try {
        const { id } = req.params;

        await client.query("BEGIN");
        transactionStarted = true;

        const requestResult = await client.query(`
            SELECT *
            FROM password_recovery_requests
            WHERE id = $1
            FOR UPDATE
        `, [id]);

        if (requestResult.rows.length === 0) {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return res.status(404).json({
                error: "Solicitação não encontrada."
            });
        }

        const recoveryRequest = requestResult.rows[0];

        if (recoveryRequest.status !== "pending") {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return res.status(409).json({
                error: "Esta solicitação já foi analisada."
            });
        }

        if (!recoveryRequest.user_id) {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return res.status(400).json({
                error: "Não existe uma conta vinculada a este e-mail."
            });
        }

        const userResult = await client.query(`
            SELECT id, email
            FROM users
            WHERE id = $1
            AND LOWER(email) = LOWER($2)
        `, [recoveryRequest.user_id, recoveryRequest.email]);

        if (userResult.rows.length === 0) {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return res.status(400).json({
                error: "Não foi possível confirmar a conta vinculada."
            });
        }

        // Token aleatório: somente o hash será armazenado.
        const resetToken = crypto.randomBytes(32).toString("hex");

        const tokenHash = crypto
            .createHash("sha256")
            .update(resetToken)
            .digest("hex");

        await client.query(`
            INSERT INTO password_reset_tokens
                (user_id, token_hash, expires_at)
            VALUES ($1, $2, NOW() + INTERVAL '15 minutes')
        `, [recoveryRequest.user_id, tokenHash]);

        await client.query(`
            UPDATE password_recovery_requests
            SET status = 'approved',
                reviewed_at = NOW()
            WHERE id = $1
        `, [id]);

        const appUrl = process.env.APP_URL;

        if (!appUrl) {
            throw new Error("APP_URL não configurada.");
        }

        const resetUrl = new URL(
            "/reset-password.html",
            appUrl
        );

        resetUrl.searchParams.set("token", resetToken);

        await client.query("COMMIT");
        transactionStarted = false;

        return res.json({
            success: true,
            message: "Solicitação aprovada. Link gerado.",
            resetLink: resetUrl.toString(),
            expiresInMinutes: 15,
            recipient: userResult.rows[0].email
        });

    } catch (error) {
        if (transactionStarted) {
            await client.query("ROLLBACK").catch(() => {});
        }

        console.error("Erro ao aprovar recuperação:", error);

        return res.status(500).json({
            error: "Não foi possível aprovar a solicitação."
        });

    } finally {
        client.release();
    }
});

// Recusar solicitação
router.post("/recovery-requests/:id/reject", async (req, res) => {
    try {
        const result = await pool.query(`
            UPDATE password_recovery_requests
            SET status = 'rejected',
                reviewed_at = NOW()
            WHERE id = $1
            AND status = 'pending'
            RETURNING id
        `, [req.params.id]);

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: "Solicitação não encontrada ou já analisada."
            });
        }

        return res.json({
            success: true,
            message: "Solicitação recusada."
        });

    } catch (error) {
        console.error("Erro ao recusar solicitação:", error);

        return res.status(500).json({
            error: "Não foi possível recusar a solicitação."
        });
    }
});

module.exports = router;
