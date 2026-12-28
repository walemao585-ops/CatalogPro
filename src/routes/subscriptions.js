
const express = require("express");
const router = express.Router();
const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");
const axios = require("axios");
const crypto = require("crypto");

// Mantenha 1.00 enquanto estiver testando.
// Altere para o preço definitivo quando terminar os testes.
const PRICE = 1.00;
const PLAN = "pro";
const MP_API = "https://api.mercadopago.com";

// ======================================
// MERCADO PAGO
// ======================================

function getMercadoPagoToken() {
    const token = process.env.MP_ENVIRONMENT === "test"
        ? process.env.MP_TEST_ACCESS_TOKEN
        : process.env.MP_ACCESS_TOKEN;

    if (!token) {
        throw new Error("Credenciais do Mercado Pago não configuradas.");
    }

    return token;
}

function getAppUrl() {
    if (!process.env.APP_URL) {
        throw new Error("APP_URL não configurada.");
    }

    return process.env.APP_URL.replace(/\/+$/, "");
}

function mpHeaders(idempotencyKey) {
    return {
        Authorization: `Bearer ${getMercadoPagoToken()}`,
        "Content-Type": "application/json",
        ...(idempotencyKey
            ? { "X-Idempotency-Key": idempotencyKey }
            : {})
    };
}

async function consultarPagamento(paymentId) {
    const response = await axios.get(
        `${MP_API}/v1/payments/${encodeURIComponent(paymentId)}`,
        {
            headers: mpHeaders(),
            timeout: 15000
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

function obterDadosPix(payment) {
    const transactionData =
        payment?.point_of_interaction?.transaction_data || {};

    return {
        qr_code: transactionData.qr_code || null,
        qr_code_base64: transactionData.qr_code_base64 || null,
        ticket_url: transactionData.ticket_url || null
    };
}

// ======================================
// REGISTRAR E ATIVAR ASSINATURA
// ======================================

async function registrarPagamentoConfirmado(payment, userId) {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        // Bloquear a assinatura para evitar ativações simultâneas.
        const subscriptionResult = await client.query(
            `SELECT status, expires_at, mp_payment_id
             FROM subscriptions
             WHERE user_id = $1
               AND mp_payment_id = $2
             FOR UPDATE`,
            [userId, String(payment.id)]
        );

        if (!subscriptionResult.rows.length) {
            throw new Error(
                "Pagamento não corresponde à assinatura cadastrada."
            );
        }

        // Registrar pagamento sem duplicar.
        const paymentResult = await client.query(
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

        const isNewPayment = paymentResult.rowCount > 0;
        const subscription = subscriptionResult.rows[0];

        // Só ativar uma vez para cada pagamento.
        if (subscription.status !== "active") {
            const activationResult = await client.query(
                `UPDATE subscriptions
                 SET status = 'active',
                     started_at = COALESCE(started_at, NOW()),
                     expires_at =
                         GREATEST(
                             COALESCE(expires_at, NOW()),
                             NOW()
                         ) + INTERVAL '1 month'
                 WHERE user_id = $1
                   AND mp_payment_id = $2
                   AND status <> 'active'
                 RETURNING expires_at`,
                [userId, String(payment.id)]
            );

            if (activationResult.rowCount > 0) {
                await client.query(
                    `INSERT INTO admin_activity_logs
                        (user_id, event_type, description)
                     VALUES ($1, 'subscription_activated', $2)`,
                    [
                        userId,
                        "Assinatura Pro ativada após confirmação do pagamento."
                    ]
                );
            }
        }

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

        return true;

    } catch (error) {
        await client.query("ROLLBACK");
        throw error;

    } finally {
        client.release();
    }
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
        const [key, ...valueParts] = part.trim().split("=");

        if (key && valueParts.length) {
            parts[key] = valueParts.join("=");
        }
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
            `SELECT
                plan,
                price,
                status,
                started_at,
                expires_at,
                pix_qr_code,
                pix_qr_code_base64,
                pix_ticket_url,
                mp_payment_id
             FROM subscriptions
             WHERE user_id = $1`,
            [req.userId]
        );

        if (!result.rows.length) {
            return res.json({
                subscribed: false,
                status: "not_subscribed",
                subscription: null,
                pix: null
            });
        }

        const subscription = result.rows[0];

        const isExpired =
            subscription.expires_at &&
            new Date(subscription.expires_at) <= new Date();

        const subscribed =
            subscription.status === "active" && !isExpired;

        return res.json({
            subscribed,
            status: isExpired ? "expired" : subscription.status,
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
// CRIAR OU RECUPERAR COBRANÇA PIX
// ======================================

router.post("/checkout", authMiddleware, async (req, res) => {
    try {
        getMercadoPagoToken();

        const appUrl = getAppUrl();

        const existing = await pool.query(
            `SELECT
                status,
                mp_payment_id,
                pix_qr_code,
                pix_qr_code_base64,
                pix_ticket_url,
                expires_at
             FROM subscriptions
             WHERE user_id = $1`,
            [req.userId]
        );

        const current = existing.rows[0];

        // Impedir uma nova cobrança para assinatura ainda válida.
        if (
            current &&
            current.status === "active" &&
            current.expires_at &&
            new Date(current.expires_at) > new Date()
        ) {
            return res.status(409).json({
                error: "Você já possui uma assinatura ativa.",
                status: "active"
            });
        }

        // Recuperar Pix pendente existente.
        if (
            current &&
            current.status === "pending" &&
            current.mp_payment_id
        ) {
            try {
                const payment = await consultarPagamento(
                    current.mp_payment_id
                );

                if (
                    pagamentoValido(
                        payment,
                        req.userId,
                        current.mp_payment_id
                    ) &&
                    payment.status === "pending"
                ) {
                    const pix = obterDadosPix(payment);

                    if (pix.qr_code) {
                        await pool.query(
                            `UPDATE subscriptions
                             SET pix_qr_code = $1,
                                 pix_qr_code_base64 = $2,
                                 pix_ticket_url = $3
                             WHERE user_id = $4
                               AND mp_payment_id = $5`,
                            [
                                pix.qr_code,
                                pix.qr_code_base64,
                                pix.ticket_url,
                                req.userId,
                                String(payment.id)
                            ]
                        );

                        return res.json({
                            success: true,
                            status: "pending",
                            payment_id: String(payment.id),
                            ...pix
                        });
                    }
                }

                if (payment.status === "approved") {
                    await registrarPagamentoConfirmado(
                        payment,
                        req.userId
                    );

                    return res.json({
                        success: true,
                        status: "approved",
                        confirmed: true
                    });
                }

            } catch (error) {
                console.error(
                    "Erro ao recuperar Pix anterior:",
                    error.response?.data || error.message
                );
            }
        }

        // Buscar dados do usuário.
        const userResult = await pool.query(
            `SELECT name, email
             FROM users
             WHERE id = $1`,
            [req.userId]
        );

        if (!userResult.rows.length) {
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

        // Criar cobrança Pix.
        const response = await axios.post(
            `${MP_API}/v1/payments`,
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
                    `${appUrl}/api/subscriptions/webhook`
            },
            {
                headers: mpHeaders(crypto.randomUUID()),
                timeout: 20000
            }
        );

        const payment = response.data;
        const pix = obterDadosPix(payment);

        console.log("Resposta Mercado Pago:", {
            id: payment.id,
            status: payment.status,
            hasQrCode: !!pix.qr_code,
            hasQrBase64: !!pix.qr_code_base64,
            hasTicketUrl: !!pix.ticket_url
        });

        if (!payment.id || !pix.qr_code) {
            console.error(
                "Resposta Pix incompleta:",
                JSON.stringify(payment)
            );

            return res.status(502).json({
                error: "O Mercado Pago não retornou o código Pix. Verifique as credenciais e a resposta do pagamento."
            });
        }

        // Salvar cobrança no banco.
        await pool.query(
            `INSERT INTO subscriptions
                (
                    user_id,
                    plan,
                    price,
                    status,
                    mp_payment_id,
                    pix_qr_code,
                    pix_qr_code_base64,
                    pix_ticket_url,
                    mp_preapproval_id,
                    checkout_url,
                    started_at,
                    expires_at
                )
             VALUES (
                $1, $2, $3, 'pending',
                $4, $5, $6, $7,
                NULL, NULL, NULL, NULL
             )
             ON CONFLICT (user_id)
             DO UPDATE SET
                plan = EXCLUDED.plan,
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
                PLAN,
                PRICE,
                String(payment.id),
                pix.qr_code,
                pix.qr_code_base64,
                pix.ticket_url
            ]
        );

        return res.json({
            success: true,
            status: payment.status,
            payment_id: String(payment.id),
            ...pix
        });

    } catch (error) {
        console.error(
            "Erro ao criar Pix:",
            error.response?.data || error.message
        );

        return res.status(500).json({
            error: error.response?.data?.message ||
                "Não foi possível gerar o Pix."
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
            !result.rows.length ||
            !result.rows[0].mp_payment_id
        ) {
            return res.json({
                confirmed: false,
                status: "not_found"
            });
        }

        const paymentId = result.rows[0].mp_payment_id;

        const payment = await consultarPagamento(paymentId);

        if (!pagamentoValido(payment, req.userId, paymentId)) {
            return res.status(403).json({
                error: "Pagamento não corresponde à assinatura."
            });
        }

        if (payment.status === "approved") {
            await registrarPagamentoConfirmado(
                payment,
                req.userId
            );

            const updated = await pool.query(
                `SELECT plan, price, status, started_at, expires_at
                 FROM subscriptions
                 WHERE user_id = $1`,
                [req.userId]
            );

            const subscription = updated.rows[0];

            return res.json({
                confirmed: subscription.status === "active",
                status: subscription.status,
                subscription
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

        if (!existing.rows.length) {
            console.warn(
                "Pagamento não corresponde ao registro da assinatura."
            );

            return res.sendStatus(200);
        }

        if (payment.status === "approved") {
            await registrarPagamentoConfirmado(payment, userId);

            console.log(
                `Pagamento ${payment.id} aprovado. Assinatura ativada.`
            );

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
                [
                    newStatus,
                    userId,
                    String(payment.id)
                ]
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
