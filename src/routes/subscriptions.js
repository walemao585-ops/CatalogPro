
const express = require("express");
const router = express.Router();
const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");
const axios = require("axios");
const crypto = require("crypto");

function getMercadoPagoToken() {
    return process.env.MP_ENVIRONMENT === "test"
        ? process.env.MP_TEST_ACCESS_TOKEN
        : process.env.MP_ACCESS_TOKEN;
}

// Validar assinatura do webhook
function validarAssinatura(req) {
    const secret = process.env.MP_WEBHOOK_SECRET;
    const signature = req.headers["x-signature"];
    const requestId = req.headers["x-request-id"];

    if (!secret || !signature || !requestId) return false;

    const parts = {};

    signature.split(",").forEach(part => {
        const [key, value] = part.trim().split("=");
        if (key && value) parts[key] = value;
    });

    const ts = parts.ts;
    const receivedHash = parts.v1;

    const dataId = String(
        req.query["data.id"] ||
        req.body?.data?.id ||
        ""
    ).toLowerCase();

    if (!ts || !receivedHash || !dataId) return false;

    const manifest = `id:${dataId};request-id:${requestId};ts:${ts};`;

    const expectedHash = crypto
        .createHmac("sha256", secret)
        .update(manifest)
        .digest("hex");

    if (!/^[a-f0-9]{64}$/i.test(receivedHash)) return false;

    const received = Buffer.from(receivedHash, "hex");
    const expected = Buffer.from(expectedHash, "hex");

    return received.length === expected.length &&
        crypto.timingSafeEqual(received, expected);
}

// Consultar assinatura do usuário
router.get("/me", authMiddleware, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT plan, price, status, started_at, expires_at
             FROM subscriptions
             WHERE user_id = $1`,
            [req.userId]
        );

        if (result.rows.length === 0) {
            return res.json({
                subscribed: false,
                status: "not_subscribed"
            });
        }

        const subscription = result.rows[0];

        return res.json({
            subscribed: subscription.status === "active",
            subscription
        });

    } catch (error) {
        console.error("Erro ao consultar assinatura:", error.message);
        return res.status(500).json({
            error: "Erro ao consultar assinatura."
        });
    }
});

// Criar checkout
router.post("/checkout", authMiddleware, async (req, res) => {
    try {
        const token = getMercadoPagoToken();

        if (!token) {
            return res.status(500).json({
                error: "Credenciais do Mercado Pago não configuradas."
            });
        }

        if (!process.env.APP_URL) {
            return res.status(503).json({
                error: "APP_URL não configurada."
            });
        }

        const existing = await pool.query(
            `SELECT status, checkout_url
             FROM subscriptions
             WHERE user_id = $1`,
            [req.userId]
        );

        if (
            existing.rows.length > 0 &&
            existing.rows[0].status === "active"
        ) {
            return res.status(409).json({
                error: "Você já possui uma assinatura ativa."
            });
        }

        if (
            existing.rows.length > 0 &&
            existing.rows[0].status === "pending" &&
            existing.rows[0].checkout_url
        ) {
            return res.json({
                success: true,
                checkout_url: existing.rows[0].checkout_url
            });
        }

        const userResult = await pool.query(
            "SELECT name, email FROM users WHERE id = $1",
            [req.userId]
        );

        if (userResult.rows.length === 0) {
            return res.status(404).json({
                error: "Usuário não encontrado."
            });
        }

        const user = userResult.rows[0];

        const response = await axios.post(
            "https://api.mercadopago.com/preapproval",
            {
                reason: "CatalogPro - Plano Pro",
                external_reference: req.userId,
                payer_email: user.email,
                auto_recurring: {
                    frequency: 1,
                    frequency_type: "months",
                    transaction_amount: 49.90,
                    currency_id: "BRL"
                },
                back_url: `${process.env.APP_URL}/?subscription=return`,
                notification_url: `${process.env.APP_URL}/api/subscriptions/webhook`,
                status: "pending"
            },
            {
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json"
                }
            }
        );

        const mpSubscription = response.data;

        if (!mpSubscription.id || !mpSubscription.init_point) {
            console.error("Resposta incompleta do Mercado Pago.");
            return res.status(502).json({
                error: "O Mercado Pago não retornou um checkout válido."
            });
        }

        await pool.query(
            `INSERT INTO subscriptions
                (user_id, plan, price, status, mp_preapproval_id, checkout_url)
             VALUES ($1, 'pro', 49.90, 'pending', $2, $3)
             ON CONFLICT (user_id)
             DO UPDATE SET
                plan = 'pro',
                price = 49.90,
                status = 'pending',
                started_at = NULL,
                expires_at = NULL,
                mp_preapproval_id = EXCLUDED.mp_preapproval_id,
                checkout_url = EXCLUDED.checkout_url`,
            [
                req.userId,
                mpSubscription.id,
                mpSubscription.init_point
            ]
        );

        return res.json({
            success: true,
            checkout_url: mpSubscription.init_point
        });

    } catch (error) {
        console.error(
            "Erro Mercado Pago:",
            error.response?.data || error.message
        );

        return res.status(500).json({
            error: "Não foi possível criar o checkout."
        });
    }
});

// Receber notificações do Mercado Pago
router.post("/webhook", async (req, res) => {
    try {
        if (!process.env.MP_WEBHOOK_SECRET) {
            console.error("MP_WEBHOOK_SECRET não configurada.");
            return res.sendStatus(500);
        }

        if (!validarAssinatura(req)) {
            console.warn("Assinatura de webhook inválida.");
            return res.sendStatus(401);
        }

        const type = req.body?.type || req.query.type;

        if (type && type !== "subscription_preapproval") {
            return res.sendStatus(200);
        }

        const subscriptionId =
            req.query["data.id"] ||
            req.body?.data?.id;

        if (!subscriptionId) {
            return res.sendStatus(400);
        }

        const token = getMercadoPagoToken();

        if (!token) {
            return res.sendStatus(500);
        }

        const response = await axios.get(
            `https://api.mercadopago.com/preapproval/${encodeURIComponent(subscriptionId)}`,
            {
                headers: {
                    Authorization: `Bearer ${token}`
                }
            }
        );

        const mpSubscription = response.data;
        const userId = mpSubscription.external_reference;

        if (!userId || !mpSubscription.id) {
            console.error("Dados incompletos da assinatura.");
            return res.sendStatus(200);
        }

        const statusMap = {
            authorized: "active",
            pending: "pending",
            paused: "paused",
            cancelled: "cancelled"
        };

        const newStatus = statusMap[mpSubscription.status];

        if (!newStatus) {
            console.warn("Status desconhecido:", mpSubscription.status);
            return res.sendStatus(200);
        }

        // Conferir se esta assinatura pertence ao usuário
        // e se o ID é exatamente o mesmo salvo no banco.
        const existing = await pool.query(
            `SELECT id
             FROM subscriptions
             WHERE user_id = $1
               AND mp_preapproval_id = $2`,
            [userId, String(mpSubscription.id)]
        );

        if (existing.rows.length === 0) {
            console.warn(
                "Webhook ignorado: assinatura não corresponde ao registro."
            );
            return res.sendStatus(200);
        }

        const startedAt =
            newStatus === "active"
                ? mpSubscription.date_created || new Date()
                : null;

        const expiresAt =
            mpSubscription.auto_recurring?.next_payment_date || null;

        await pool.query(
            `UPDATE subscriptions
             SET status = $1,
                 started_at = COALESCE(started_at, $2),
                 expires_at = $3
             WHERE user_id = $4
               AND mp_preapproval_id = $5`,
            [
                newStatus,
                startedAt,
                expiresAt,
                userId,
                String(mpSubscription.id)
            ]
        );

        console.log(
            `Assinatura ${mpSubscription.id} atualizada: ${newStatus}`
        );

        return res.sendStatus(200);

    } catch (error) {
        console.error(
            "Erro no webhook:",
            error.response?.data || error.message
        );

        return res.sendStatus(500);
    }
});

module.exports = router;
