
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

// Validar assinatura enviada pelo Mercado Pago
function validarAssinatura(req) {
    const secret = process.env.MP_WEBHOOK_SECRET;
    const signature = req.headers["x-signature"];
    const requestId = req.headers["x-request-id"];

    if (!secret || !signature || !requestId) {
        return false;
    }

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

    if (!ts || !receivedHash || !dataId) {
        return false;
    }

    const manifest =
        `id:${dataId};request-id:${requestId};ts:${ts};`;

    const expectedHash = crypto
        .createHmac("sha256", secret)
        .update(manifest)
        .digest("hex");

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

// Criar checkout de assinatura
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

        await pool.query(
            `INSERT INTO subscriptions
                (user_id, plan, price, status, mp_preapproval_id, checkout_url)
             VALUES ($1, 'pro', 49.90, 'pending', $2, $3)
             ON CONFLICT (user_id)
             DO UPDATE SET
                plan = 'pro',
                price = 49.90,
                status = 'pending',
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

        if (
            type &&
            type !== "subscription_preapproval"
        ) {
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

        // Consultar o estado real diretamente no Mercado Pago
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

        if (!userId) {
            console.error("Assinatura sem external_reference.");
            return res.sendStatus(200);
        }

        const statusMap = {
            authorized: "active",
            pending: "pending",
            paused: "paused",
            cancelled: "cancelled"
        };

        const newStatus =
            statusMap[mpSubscription.status] || "pending";

        const startedAt =
            newStatus === "active"
                ? mpSubscription.date_created || new Date()
                : null;

        const expiresAt =
            mpSubscription.auto_recurring?.next_payment_date || null;

        await pool.query(
            `INSERT INTO subscriptions
                (user_id, plan, price, status, started_at,
                 expires_at, mp_preapproval_id)
             VALUES ($1, 'pro', 49.90, $2, $3, $4, $5)
             ON CONFLICT (user_id)
             DO UPDATE SET
                status = EXCLUDED.status,
                started_at = COALESCE(
                    subscriptions.started_at,
                    EXCLUDED.started_at
                ),
                expires_at = EXCLUDED.expires_at,
                mp_preapproval_id = EXCLUDED.mp_preapproval_id`,
            [
                userId,
                newStatus,
                startedAt,
                expiresAt,
                mpSubscription.id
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
