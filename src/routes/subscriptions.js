
const express = require("express");
const router = express.Router();
const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");
const axios = require("axios");
const crypto = require("crypto");

const MP_API = "https://api.mercadopago.com";

const PLANS = {
    basico: { name: "Básico", price: 29.90 },
    popular: { name: "Popular", price: 49.90 },
    pro: { name: "Pro", price: 79.90 }
};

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

function obterDadosPix(payment) {
    const data =
        payment?.point_of_interaction?.transaction_data || {};

    return {
        qr_code: data.qr_code || null,
        qr_code_base64: data.qr_code_base64 || null,
        ticket_url: data.ticket_url || null
    };
}

function arredondar(valor) {
    return Math.round(
        (Number(valor) + Number.EPSILON) * 100
    ) / 100;
}

function pagamentoValido(payment, intent, userId) {
    return (
        String(payment.id) === String(intent.mp_payment_id) &&
        String(payment.external_reference) === String(userId) &&
        payment.currency_id === "BRL" &&
        arredondar(payment.transaction_amount) ===
            arredondar(intent.price)
    );
}

function planoValido(plan) {
    return Object.prototype.hasOwnProperty.call(PLANS, plan);
}

// ======================================
// APLICAR DOWNGRADES VENCIDOS
// ======================================

async function aplicarDowngradesVencidos() {
    const result = await pool.query(
        `UPDATE subscriptions
         SET plan = scheduled_plan,
             price = scheduled_price,
             status = 'expired',
             scheduled_plan = NULL,
             scheduled_price = NULL,
             scheduled_at = NULL
         WHERE scheduled_plan IS NOT NULL
           AND scheduled_price IS NOT NULL
           AND scheduled_at <= NOW()
           AND expires_at <= NOW()
           AND status = 'active'
         RETURNING user_id, plan`
    );

    for (const subscription of result.rows) {
        console.log(
            `Downgrade aplicado: usuário ${subscription.user_id} agora está no plano ${subscription.plan}.`
        );
    }

    return result.rowCount;
}

// Verifica os downgrades ao iniciar o servidor.
aplicarDowngradesVencidos().catch(error => {
    console.error("Erro ao aplicar downgrades:", error.message);
});

// Verifica novamente a cada minuto.
const downgradeInterval = setInterval(() => {
    aplicarDowngradesVencidos().catch(error => {
        console.error("Erro ao verificar downgrades:", error.message);
    });
}, 60 * 1000);

downgradeInterval.unref();

// ======================================
// CALCULAR UPGRADE PROPORCIONAL
// ======================================

function calcularUpgrade(current, newPlan) {
    const oldPrice = Number(current.price);
    const newPrice = Number(newPlan.price);

    const start = current.started_at
        ? new Date(current.started_at).getTime()
        : Date.now() - 30 * 24 * 60 * 60 * 1000;

    const end = new Date(current.expires_at).getTime();
    const now = Date.now();

    if (!Number.isFinite(end) || end <= now) {
        return 0;
    }

    const totalDuration = Math.max(end - start, 1);
    const remainingDuration = Math.max(end - now, 0);

    const remainingRatio = Math.min(
        remainingDuration / totalDuration,
        1
    );

    const difference = Math.max(newPrice - oldPrice, 0);

    return arredondar(difference * remainingRatio);
}

// ======================================
// REGISTRAR PAGAMENTO CONFIRMADO
// ======================================

async function registrarPagamentoConfirmado(payment) {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const intentResult = await client.query(
            `SELECT *
             FROM subscription_checkout_intents
             WHERE mp_payment_id = $1
             FOR UPDATE`,
            [String(payment.id)]
        );

        if (!intentResult.rows.length) {
            throw new Error("Cobrança não encontrada.");
        }

        const intent = intentResult.rows[0];

        if (intent.status === "approved") {
            await client.query("COMMIT");
            return { confirmed: true, duplicate: true };
        }

        if (
            !planoValido(intent.plan) ||
            !paymentValidoInterno(payment, intent)
        ) {
            throw new Error("Dados do pagamento inválidos.");
        }

        const subscriptionResult = await client.query(
            `SELECT *
             FROM subscriptions
             WHERE user_id = $1
             FOR UPDATE`,
            [intent.user_id]
        );

        const current = subscriptionResult.rows[0];

        await client.query(
            `INSERT INTO subscription_payments
                (user_id, mp_payment_id, amount, currency, status, paid_at)
             VALUES ($1, $2, $3, 'BRL', 'approved', $4)
             ON CONFLICT (mp_payment_id) DO NOTHING`,
            [
                intent.user_id,
                String(payment.id),
                Number(payment.transaction_amount),
                payment.date_approved
                    ? new Date(payment.date_approved)
                    : new Date()
            ]
        );

        // UPGRADE
        if (intent.purpose === "upgrade") {
            const stillActive = Boolean(
                current &&
                current.status === "active" &&
                current.expires_at &&
                new Date(current.expires_at) > new Date()
            );

            const selectedPrice = PLANS[intent.plan].price;
            const currentPrice = Number(current?.price || 0);

            if (!stillActive || selectedPrice <= currentPrice) {
                await client.query(
                    `UPDATE subscription_checkout_intents
                     SET status = 'review',
                         updated_at = NOW()
                     WHERE mp_payment_id = $1`,
                    [String(payment.id)]
                );

                await client.query(
                    `INSERT INTO admin_activity_logs
                        (user_id, event_type, description)
                     VALUES ($1, 'payment_review', $2)`,
                    [
                        intent.user_id,
                        `Pagamento ${payment.id} aprovado, mas o upgrade precisa de análise manual.`
                    ]
                );

                await client.query("COMMIT");

                return {
                    confirmed: true,
                    review: true
                };
            }

            await client.query(
                `UPDATE subscriptions
                 SET plan = $1,
                     price = $2,
                     scheduled_plan = NULL,
                     scheduled_price = NULL,
                     scheduled_at = NULL,
                     pending_plan = NULL,
                     pending_price = NULL,
                     pending_mp_payment_id = NULL
                 WHERE user_id = $3`,
                [
                    intent.plan,
                    selectedPrice,
                    intent.user_id
                ]
            );

        } else {
            // NOVA ASSINATURA OU RENOVAÇÃO
            const selectedPrice = PLANS[intent.plan].price;

            await client.query(
                `INSERT INTO subscriptions
                    (
                        user_id,
                        plan,
                        price,
                        status,
                        started_at,
                        expires_at,
                        mp_payment_id,
                        pix_qr_code,
                        pix_qr_code_base64,
                        pix_ticket_url,
                        scheduled_plan,
                        scheduled_price,
                        scheduled_at,
                        pending_plan,
                        pending_price,
                        pending_mp_payment_id
                    )
                 VALUES (
                    $1, $2, $3, 'active',
                    NOW(), NOW() + INTERVAL '30 days',
                    $4, NULL, NULL, NULL,
                    NULL, NULL, NULL,
                    NULL, NULL, NULL
                 )
                 ON CONFLICT (user_id)
                 DO UPDATE SET
                    plan = EXCLUDED.plan,
                    price = EXCLUDED.price,
                    status = 'active',
                    started_at = CASE
                        WHEN subscriptions.expires_at > NOW()
                        THEN subscriptions.started_at
                        ELSE NOW()
                    END,
                    expires_at = GREATEST(
                        COALESCE(subscriptions.expires_at, NOW()),
                        NOW()
                    ) + INTERVAL '30 days',
                    mp_payment_id = EXCLUDED.mp_payment_id,
                    pix_qr_code = NULL,
                    pix_qr_code_base64 = NULL,
                    pix_ticket_url = NULL,
                    scheduled_plan = NULL,
                    scheduled_price = NULL,
                    scheduled_at = NULL,
                    pending_plan = NULL,
                    pending_price = NULL,
                    pending_mp_payment_id = NULL`,
                [
                    intent.user_id,
                    intent.plan,
                    selectedPrice,
                    String(payment.id)
                ]
            );
        }

        await client.query(
            `UPDATE subscription_checkout_intents
             SET status = 'approved',
                 updated_at = NOW()
             WHERE mp_payment_id = $1`,
            [String(payment.id)]
        );

        await client.query(
            `INSERT INTO admin_activity_logs
                (user_id, event_type, description)
             VALUES ($1, 'payment_approved', $2)`,
            [
                intent.user_id,
                `Pagamento de R$ ${Number(payment.transaction_amount).toFixed(2)} confirmado.`
            ]
        );

        await client.query("COMMIT");

        return { confirmed: true };

    } catch (error) {
        await client.query("ROLLBACK");
        throw error;

    } finally {
        client.release();
    }
}

// Validação adicional do pagamento dentro da confirmação.
function paymentValidoInterno(payment, intent) {
    return (
        String(payment.id) === String(intent.mp_payment_id) &&
        payment.currency_id === "BRL" &&
        arredondar(payment.transaction_amount) ===
            arredondar(intent.price) &&
        payment.status === "approved"
    );
}

// ======================================
// VALIDAR WEBHOOK DO MERCADO PAGO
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
        const [key, ...values] = part.trim().split("=");

        if (key && values.length) {
            parts[key] = values.join("=");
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
        // Aplica downgrade caso a data de vencimento já tenha chegado.
        await aplicarDowngradesVencidos();

        const result = await pool.query(
            `SELECT
                plan,
                price,
                status,
                started_at,
                expires_at,
                scheduled_plan,
                scheduled_price,
                scheduled_at,
                pending_plan,
                pending_price,
                pix_qr_code,
                pix_qr_code_base64,
                pix_ticket_url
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

        const isExpired = Boolean(
            subscription.expires_at &&
            new Date(subscription.expires_at) <= new Date()
        );

        const subscribed =
            subscription.status === "active" && !isExpired;

        return res.json({
            subscribed,
            status: isExpired ? "expired" : subscription.status,
            subscription,
            pix: null
        });

    } catch (error) {
        console.error("Erro ao consultar assinatura:", error.message);

        return res.status(500).json({
            error: "Erro ao consultar assinatura."
        });
    }
});

// ======================================
// CANCELAR DOWNGRADE PROGRAMADO
// ======================================

router.post("/cancel-downgrade", authMiddleware, async (req, res) => {
    try {
        const result = await pool.query(
            `UPDATE subscriptions
             SET scheduled_plan = NULL,
                 scheduled_price = NULL,
                 scheduled_at = NULL
             WHERE user_id = $1
               AND scheduled_plan IS NOT NULL
               AND status = 'active'
               AND expires_at > NOW()
             RETURNING plan, price, expires_at`,
            [req.userId]
        );

        if (!result.rows.length) {
            return res.status(400).json({
                error: "Não existe downgrade ativo para cancelar."
            });
        }

        return res.json({
            success: true,
            cancelled: true,
            subscription: result.rows[0],
            message: "Downgrade cancelado. Seu plano atual foi mantido."
        });

    } catch (error) {
        console.error("Erro ao cancelar downgrade:", error.message);

        return res.status(500).json({
            error: "Não foi possível cancelar o downgrade."
        });
    }
});

// ======================================
// CRIAR OU RECUPERAR PIX
// ======================================

router.post("/checkout", authMiddleware, async (req, res) => {
    let client;

    try {
        await aplicarDowngradesVencidos();

        getMercadoPagoToken();

        const appUrl = getAppUrl();

        const requestedPlan = String(
            req.body?.plan || ""
        ).toLowerCase();

        if (!planoValido(requestedPlan)) {
            return res.status(400).json({
                error: "Selecione um plano válido.",
                available_plans: Object.keys(PLANS)
            });
        }

        const selectedPlan = PLANS[requestedPlan];

        client = await pool.connect();
        await client.query("BEGIN");

        // Evita dois checkouts simultâneos para o mesmo usuário.
        await client.query(
            "SELECT pg_advisory_xact_lock(hashtext($1))",
            [String(req.userId)]
        );

        const subscriptionResult = await client.query(
            `SELECT *
             FROM subscriptions
             WHERE user_id = $1
             FOR UPDATE`,
            [req.userId]
        );

        const current = subscriptionResult.rows[0];

        const isActive = Boolean(
            current &&
            current.status === "active" &&
            current.expires_at &&
            new Date(current.expires_at) > new Date()
        );

        // Recuperar cobrança pendente.
        const pendingResult = await client.query(
            `SELECT *
             FROM subscription_checkout_intents
             WHERE user_id = $1
               AND status = 'pending'
             ORDER BY created_at DESC
             LIMIT 1`,
            [req.userId]
        );

        if (pendingResult.rows.length) {
            const intent = pendingResult.rows[0];

            if (intent.mp_payment_id) {
                let payment;

                try {
                    payment = await consultarPagamento(
                        intent.mp_payment_id
                    );
                } catch (error) {
                    await client.query("ROLLBACK");

                    return res.status(502).json({
                        error: "Não foi possível consultar seu Pix pendente. Tente novamente."
                    });
                }

                if (!pagamentoValido(payment, intent, req.userId)) {
                    await client.query("ROLLBACK");

                    return res.status(403).json({
                        error: "A cobrança encontrada não corresponde à sua conta."
                    });
                }

                if (payment.status === "approved") {
                    await client.query("COMMIT");
                    client.release();
                    client = null;

                    const result =
                        await registrarPagamentoConfirmado(payment);

                    return res.json({
                        success: true,
                        confirmed: true,
                        ...result
                    });
                }

                if (
                    payment.status === "pending" ||
                    payment.status === "in_process"
                ) {
                    const pix = obterDadosPix(payment);

                    await client.query("COMMIT");

                    return res.json({
                        success: true,
                        status: "pending",
                        payment_id: String(payment.id),
                        amount: Number(intent.price),
                        plan: intent.plan,
                        purpose: intent.purpose,
                        ...pix
                    });
                }

                const statusMap = {
                    rejected: "rejected",
                    cancelled: "cancelled",
                    refunded: "cancelled",
                    charged_back: "cancelled"
                };

                await client.query(
                    `UPDATE subscription_checkout_intents
                     SET status = $1,
                         updated_at = NOW()
                     WHERE mp_payment_id = $2`,
                    [
                        statusMap[payment.status] || "cancelled",
                        String(payment.id)
                    ]
                );
            }
        }

        let purpose = "new";
        let amount = selectedPlan.price;

        if (isActive) {
            const currentPrice = Number(current.price);
            const selectedPrice = selectedPlan.price;

            // Mesmo plano: cancelar downgrade ou informar que já está ativo.
            if (selectedPrice === currentPrice) {
                if (current.scheduled_plan) {
                    await client.query(
                        `UPDATE subscriptions
                         SET scheduled_plan = NULL,
                             scheduled_price = NULL,
                             scheduled_at = NULL
                         WHERE user_id = $1`,
                        [req.userId]
                    );

                    await client.query("COMMIT");

                    return res.json({
                        success: true,
                        cancelled: true,
                        message: "Downgrade cancelado. Seu plano atual foi mantido."
                    });
                }

                await client.query("ROLLBACK");

                return res.status(409).json({
                    error: "Você já possui esse plano ativo.",
                    status: "active"
                });
            }

            // DOWNGRADE: apenas agendar.
            if (selectedPrice < currentPrice) {
                await client.query(
                    `UPDATE subscriptions
                     SET scheduled_plan = $1,
                         scheduled_price = $2,
                         scheduled_at = expires_at
                     WHERE user_id = $3`,
                    [
                        requestedPlan,
                        selectedPrice,
                        req.userId
                    ]
                );

                await client.query("COMMIT");

                return res.json({
                    success: true,
                    scheduled: true,
                    plan: requestedPlan,
                    plan_name: selectedPlan.name,
                    price: selectedPrice,
                    scheduled_at: current.expires_at,
                    message: "Seu downgrade foi programado para o vencimento."
                });
            }

            // UPGRADE.
            purpose = "upgrade";
            amount = calcularUpgrade(current, selectedPlan);

            if (amount <= 0) {
                await client.query("ROLLBACK");

                return res.status(400).json({
                    error: "Não foi possível calcular o valor do upgrade."
                });
            }

        } else if (current) {
            // ASSINATURA EXPIRADA: renovação.
            purpose = "renewal";
            amount = selectedPlan.price;
        }

        amount = arredondar(amount);

        const userResult = await client.query(
            `SELECT name, email
             FROM users
             WHERE id = $1`,
            [req.userId]
        );

        if (!userResult.rows.length) {
            await client.query("ROLLBACK");

            return res.status(404).json({
                error: "Usuário não encontrado."
            });
        }

        const user = userResult.rows[0];

        if (!user.email) {
            await client.query("ROLLBACK");

            return res.status(400).json({
                error: "Sua conta precisa ter um e-mail cadastrado."
            });
        }

        const description = purpose === "upgrade"
            ? `CatalogPro - Upgrade para ${selectedPlan.name}`
            : `CatalogPro - Plano ${selectedPlan.name} mensal`;

        const response = await axios.post(
            `${MP_API}/v1/payments`,
            {
                transaction_amount: amount,
                description,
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

        if (!payment.id || !pix.qr_code) {
            await client.query("ROLLBACK");

            return res.status(502).json({
                error: "O Mercado Pago não retornou o código Pix."
            });
        }

        await client.query(
            `INSERT INTO subscription_checkout_intents
                (
                    user_id,
                    mp_payment_id,
                    plan,
                    price,
                    purpose,
                    status,
                    pix_qr_code,
                    pix_qr_code_base64,
                    pix_ticket_url,
                    updated_at
                )
             VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7, $8, NOW())`,
            [
                req.userId,
                String(payment.id),
                requestedPlan,
                amount,
                purpose,
                pix.qr_code,
                pix.qr_code_base64,
                pix.ticket_url
            ]
        );

        await client.query("COMMIT");

        return res.json({
            success: true,
            status: payment.status,
            payment_id: String(payment.id),
            plan: requestedPlan,
            plan_name: selectedPlan.name,
            price: amount,
            amount,
            purpose,
            ...pix
        });

    } catch (error) {
        if (client) {
            try {
                await client.query("ROLLBACK");
            } catch {}
        }

        console.error(
            "Erro ao criar Pix:",
            error.response?.data || error.message
        );

        return res.status(500).json({
            error: error.response?.data?.message ||
                "Não foi possível gerar o Pix."
        });

    } finally {
        if (client) {
            client.release();
        }
    }
});

// ======================================
// SINCRONIZAR PAGAMENTO
// ======================================

router.get("/sync", authMiddleware, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT *
             FROM subscription_checkout_intents
             WHERE user_id = $1
               AND status = 'pending'
             ORDER BY created_at DESC
             LIMIT 1`,
            [req.userId]
        );

        if (!result.rows.length) {
            return res.json({
                confirmed: false,
                status: "not_found"
            });
        }

        const intent = result.rows[0];

        if (!intent.mp_payment_id) {
            return res.json({
                confirmed: false,
                status: "not_found"
            });
        }

        const payment = await consultarPagamento(
            intent.mp_payment_id
        );

        if (!pagamentoValido(payment, intent, req.userId)) {
            return res.status(403).json({
                error: "Pagamento não corresponde à cobrança."
            });
        }

        if (payment.status === "approved") {
            const confirmation =
                await registrarPagamentoConfirmado(payment);

            const updated = await pool.query(
                `SELECT
                    plan,
                    price,
                    status,
                    started_at,
                    expires_at,
                    scheduled_plan,
                    scheduled_price,
                    scheduled_at
                 FROM subscriptions
                 WHERE user_id = $1`,
                [req.userId]
            );

            return res.json({
                confirmed: true,
                status: confirmation.review
                    ? "review"
                    : "active",
                review: Boolean(confirmation.review),
                subscription: updated.rows[0] || null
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

        const intentResult = await pool.query(
            `SELECT *
             FROM subscription_checkout_intents
             WHERE mp_payment_id = $1
               AND user_id = $2`,
            [String(payment.id), userId]
        );

        if (!intentResult.rows.length) {
            console.warn("Cobrança não encontrada no histórico.");
            return res.sendStatus(200);
        }

        const intent = intentResult.rows[0];

        if (!pagamentoValido(payment, intent, userId)) {
            console.warn("Pagamento com dados inválidos.");
            return res.sendStatus(200);
        }

        if (payment.status === "approved") {
            await registrarPagamentoConfirmado(payment);

            console.log(
                `Pagamento ${payment.id} aprovado para ${userId}.`
            );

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

        if (newStatus && intent.status !== "approved") {
            await pool.query(
                `UPDATE subscription_checkout_intents
                 SET status = $1,
                     updated_at = NOW()
                 WHERE mp_payment_id = $2
                   AND status <> 'approved'`,
                [newStatus, String(payment.id)]
            );
        }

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
