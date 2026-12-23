
const express = require("express");
const router = express.Router();
const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");

const axios = require("axios");

function getMercadoPagoToken() {
    if (process.env.MP_ENVIRONMENT === "test") {
        return process.env.MP_TEST_ACCESS_TOKEN;
    }

    return process.env.MP_ACCESS_TOKEN;
}

// Consultar assinatura do usuário
router.get("/me", authMiddleware, async (req, res) => {
    try {
        const sql = `
            SELECT plan, price, status, started_at, expires_at
            FROM subscriptions
            WHERE user_id = $1
        `;

        const result = await pool.query(sql, [req.userId]);

        if (result.rows.length === 0) {
            return res.json({
                subscribed: false,
                status: "not_subscribed"
            });
        }

        const subscription = result.rows[0];

        const active =
            subscription.status === "active" &&
            subscription.expires_at &&
            new Date(subscription.expires_at) > new Date();

        return res.json({
            subscribed: Boolean(active),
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

        // Ainda não criamos cobranças enquanto não houver URL pública.
        if (!process.env.APP_URL) {
            return res.status(503).json({
                error: "Configure APP_URL com o endereço público do CatalogPro antes de criar o checkout."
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
                status: "pending"
            },
            {
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json"
                }
            }
        );

        return res.json({
            success: true,
            checkout_url: response.data.init_point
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

module.exports = router;
