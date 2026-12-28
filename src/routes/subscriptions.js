
const express = require("express");
const router = express.Router();
const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");
const axios = require("axios");
const crypto = require("crypto");

const PRICE = 49.90;

// ======================================
// MERCADO PAGO
// ======================================

function getMercadoPagoToken() {
    return process.env.MP_ENVIRONMENT === "test"
        ? process.env.MP_TEST_ACCESS_TOKEN
        : process.env.MP_ACCESS_TOKEN;
}

async function consultarPagamento(paymentId) {
    const token = getMercadoPagoToken();

    if (!token) {
        throw new Error("Credenciais do Mercado Pago não configuradas.");
    }

    const response = await axios.get(
        `https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`,
        {
            headers: {
                Authorization: `Bearer ${token}`
            }
        }
    );

    return response.data;
}

function pagamentoValido(payment, userId, paymentId) {
    return (
        String(payment.id) === String(paymentId) &&
        String(payment.external_reference) === String(userId) &&
        payment.currency_id === "BRL" &&
        Number(payment.transaction_amount) === PRICE
    );
}

// ======================================
// REGISTRAR PAGAMENTO CONFIRMADO
// ======================================

async function registrarPagamentoConfirmado(payment, userId) {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const result = await client.query(
            `INSERT INTO subscription_payments
                (user_id, mp_payment_id, amount, currency, status, paid_at)
             VALUES ($1, $2, $3, $4, 'approved', $5)
             ON CONFLICT (mp_payment_id) DO NOTHING
             RETURNING id`,
            [
                userId,
                String(payment.id),
                Number(payment.transaction_amount),
                payment.currency_id || "BRL",
                payment.date_approved
                    ? new Date(payment.date_approved)
                    : new Date()
            ]
        );

        const isNewPayment = result.rowCount > 0;

        if (isNewPayment) {
            await client.query(
                `INSERT INTO admin_activity_logs
                    (user_id, event_type, description)
                 VALUES ($1, 'payment_approved', $2)`,
                [
                    userId,
                    `Pagamento de R$ ${Number(payment.transaction_amount).toFixed(2)} confirmado.`
                ]
            );
        }

        await client.query("COMMIT");

        return isNewPayment;

    } catch (error) {
        await client.query("ROLLBACK");
        throw error;

    } finally {
        client.release();
    }
}

// ======================================
// ATIVAR ASSINATURA
// ======================================

async function ativarAssinatura(userId, paymentId) {
    const result = await pool.query(
        `UPDATE subscriptions
         SET status = 'active',
             started_at = COALESCE(started_at, NOW()),
             expires_at = NOW() + INTERVAL '1 month'
         WHERE user_id = $1
           AND mp_payment_id = $2
           AND status = 'pending'
         RETURNING expires_at`,
        [userId, String(paymentId)]
    );

    if (result.rowCount > 0) {
        await pool.query(
            `INSERT INTO admin_activity_logs
                (user_id, event_type, description)
             VALUES ($1, 'subscription_activated', $2)`,
            [
                userId,
                "Assinatura Pro ativada após confirmação do pagamento."
            ]
        );
    }

    return result.rowCount > 0;
}

// ======================================
// VALIDAR ASSINATURA DO WEBHOOK
// ======================================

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

    const manifest = `id:${dataId};request-id:${requestId};ts:${ts};`;

    const expectedHash = crypto
        .createHmac("sha256", secret)
        .update(manifest)
        .digest("hex");

    if (!/^[a-f0-9]{64}$/i.test(receivedHash)) {
        return false;
    }

    const received = Buffer.from(receivedHash, "hex");
    const expected = Buffer.from(expectedHash, "hex");

    return (
        received.length === expected.length &&
        crypto.timingSafeEqual(received, expected)
    );
}

// ======================================
// CONSULTAR ASSINATURA
// ======================================

router.get("/me", authMiddleware, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT plan, price, status, started_at, expires_at,
                    pix_qr_code, pix_qr_code_base64, pix_ticket_url,
                    mp_payment_id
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

        const subscribed =
            subscription.status === "active" &&
            (
                !subscription.expires_at ||
                new Date(subscription.expires_at) > new Date()
            );

        return res.json({
            subscribed,
            status: subscription.status,
            subscription,
            pix: subscription.status === "pending"
                ? {
                    qr_code: subscription.pix_qr_code,
                    qr_code_base64: subscription.pix_qr_code_base64,
                    ticket_url: subscription.pix_ticket_url
                }
                : null
        });

    } catch (error) {
        console.error("Erro ao consultar assinatura:", error.message);

        return res.status(500).json({
            error: "Erro ao consultar assinatura."
        });
    }
});

// ======================================
// CRIAR COBRANÇA PIX
// ======================================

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
            `SELECT status, mp_payment_id, pix_qr_code,
                    pix_qr_code_base64, pix_ticket_url, expires_at
             FROM subscriptions
             WHERE user_id = $1`,
            [req.userId]
        );

        if (
            existing.rows.length > 0 &&
            existing.rows[0].status === "active" &&
            (
                !existing.rows[0].expires_at ||
                new Date(existing.rows[0].expires_at) > new Date()
            )
        ) {
            return res.status(409).json({
                error: "Você já possui uma assinatura ativa."
            });
        }

        if (
            existing.rows.length > 0 &&
            existing.rows[0].status === "pending" &&
            existing.rows[0].mp_payment_id &&
            existing.rows[0].pix_qr_code
        ) {
            return res.json({
                success: true,
                status: "pending",
                payment_id: existing.rows[0].mp_payment_id,
                qr_code: existing.rows[0].pix_qr_code,
                qr_code_base64: existing.rows[0].pix_qr_code_base64,
                ticket_url: existing.rows[0].pix_ticket_url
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

        if (!user.email) {
            return res.status(400).json({
                error: "Sua conta precisa ter um e-mail cadastrado."
            });
        }

        const response = await axios.post(
            "https://api.mercadopago.com/v1/payments",
            {
                transaction_amount: PRICE,
                description: "CatalogPro - Plano Pro mensal",
                payment_method_id: "pix",
                external_reference: String(req.userId),
                payer: {
                    email: user.email,
                    first_name: user.name || "Cliente"
                },
                notification_url:
                    `${process.env.APP_URL}/api/subscriptions/webhook`
            },
            {
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json",
                    "X-Idempotency-Key": crypto.randomUUID()
                }
            }
        );

        const payment = response.data;
        const transactionData =
            payment.point_of_interaction?.transaction_data;

        if (!payment.id || !transactionData?.qr_code) {
            console.error("Resposta Pix incompleta:", payment);

            return res.status(502).json({
                error: "O Mercado Pago não retornou os dados do Pix."
            });
        }

        await pool.query(
            `INSERT INTO subscriptions
                (user_id, plan, price, status,
                 mp_payment_id, pix_qr_code,
                 pix_qr_code_base64, pix_ticket_url,
                 mp_preapproval_id, checkout_url,
                 started_at, expires_at)
             VALUES ($1, 'pro', $2, 'pending',
                     $3, $4, $5, $6, NULL, NULL, NULL, NULL)
             ON CONFLICT (user_id)
             DO UPDATE SET
                plan = 'pro',
                price = EXCLUDED.price,
                status = 'pending',
                mp_payment_id = EXCLUDED.mp_payment_id,
                pix_qr_code = EXCLUDED.pix_qr_code,
                pix_qr_code_base64 = EXCLUDED.pix_qr_code_base64,
                pix_ticket_url = EXCLUDED.pix_ticket_url,
                mp_preapproval_id = NULL,
                checkout_url = NULL,
                started_at = NULL,
                expires_at = NULL`,
            [
                req.userId,
                PRICE,
                String(payment.id),
                transactionData.qr_code,
                transactionData.qr_code_base64 || null,
                transactionData.ticket_url || null
            ]
        );

        return res.json({
            success: true,
            status: payment.status,
            payment_id: String(payment.id),
            qr_code: transactionData.qr_code,
            qr_code_base64: transactionData.qr_code_base64 || null,
            ticket_url: transactionData.ticket_url || null
        });

    } catch (error) {
        console.error(
            "Erro ao criar Pix:",
            error.response?.data || error.message
        );

        return res.status(500).json({
            error: "Não foi possível gerar o Pix."
        });
    }
});

// ======================================
// SINCRONIZAR PAGAMENTO
// ======================================

router.get("/sync", authMiddleware, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT mp_payment_id, status
             FROM subscriptions
             WHERE user_id = $1`,
            [req.userId]
        );

        if (
            result.rows.length === 0 ||
            !result.rows[0].mp_payment_id
        ) {
            return res.json({
                confirmed: false,
                status: "not_found"
            });
        }

        const subscription = result.rows[0];

        const payment = await consultarPagamento(
            subscription.mp_payment_id
        );

        if (!pagamentoValido(
            payment,
            req.userId,
            subscription.mp_payment_id
        )) {
            return res.status(403).json({
                error: "Pagamento não corresponde à assinatura."
            });
        }

        if (payment.status === "approved") {
            await registrarPagamentoConfirmado(payment, req.userId);

            await ativarAssinatura(
                req.userId,
                payment.id
            );

            const updated = await pool.query(
                `SELECT plan, price, status, started_at, expires_at
                 FROM subscriptions
                 WHERE user_id = $1`,
                [req.userId]
            );

            const current = updated.rows[0];

            return res.json({
                confirmed: current.status === "active",
                status: current.status,
                subscription: current
            });
        }

        return res.json({
            confirmed: false,
            status: payment.status
        });

    } catch (error) {
        console.error(
            "Erro ao sincronizar pagamento:",
            error.response?.data || error.message
        );

        return res.status(500).json({
            error: "Não foi possível consultar o pagamento."
        });
    }
});

// ======================================
// WEBHOOK PIX
// ======================================

router.post("/webhook", async (req, res) => {
    try {
        if (!validarAssinatura(req)) {
            console.warn("Assinatura de webhook inválida.");
            return res.sendStatus(401);
        }

        const type = req.body?.type || req.query.type;

        if (type && type !== "payment") {
            return res.sendStatus(200);
        }

        const paymentId =
            req.query["data.id"] ||
            req.body?.data?.id;

        if (!paymentId) {
            return res.sendStatus(400);
        }

        const payment = await consultarPagamento(paymentId);
        const userId = payment.external_reference;

        if (!userId || !payment.id) {
            return res.sendStatus(200);
        }

        if (!pagamentoValido(payment, userId, paymentId)) {
            console.warn("Pagamento com dados inválidos.");
            return res.sendStatus(200);
        }

        const existing = await pool.query(
            `SELECT status
             FROM subscriptions
             WHERE user_id = $1
               AND mp_payment_id = $2`,
            [userId, String(payment.id)]
        );

        if (existing.rows.length === 0) {
            console.warn("Pagamento não corresponde ao registro.");
            return res.sendStatus(200);
        }

        if (payment.status === "approved") {
            await registrarPagamentoConfirmado(payment, userId);

            await ativarAssinatura(userId, payment.id);

            console.log(`Pagamento ${payment.id} aprovado.`);
            return res.sendStatus(200);
        }

        if (existing.rows[0].status === "active") {
            return res.sendStatus(200);
        }

        const statusMap = {
            pending: "pending",
            in_process: "pending",
            rejected: "rejected",
            cancelled: "cancelled",
            refunded: "cancelled",
            charged_back: "cancelled"
        };

        const newStatus = statusMap[payment.status];

        if (newStatus) {
            await pool.query(
                `UPDATE subscriptions
                 SET status = $1
                 WHERE user_id = $2
                   AND mp_payment_id = $3
                   AND status <> 'active'`,
                [newStatus, userId, String(payment.id)]
            );
        }

        console.log(
            `Pagamento ${payment.id} processado: ${payment.status}`
        );

        return res.sendStatus(200);

    } catch (error) {
        console.error(
            "Erro no webhook Pix:",
            error.response?.data || error.message
        );

        return res.sendStatus(500);
    }
});

module.exports = router;
