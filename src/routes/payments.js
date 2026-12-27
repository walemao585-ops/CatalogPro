
const express = require("express");
const axios = require("axios");
const jwt = require("jsonwebtoken");

const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");
const { encrypt } = require("../utils/encryption");

const router = express.Router();

const MP_AUTH_URL = "https://auth.mercadopago.com.br/authorization";
const MP_TOKEN_URL = "https://api.mercadopago.com/oauth/token";

function getOAuthConfig() {
    const { MP_CLIENT_ID, MP_CLIENT_SECRET, MP_REDIRECT_URI } = process.env;

    if (!MP_CLIENT_ID || !MP_CLIENT_SECRET || !MP_REDIRECT_URI) {
        throw new Error("Configuração OAuth do Mercado Pago incompleta.");
    }

    return {
        clientId: MP_CLIENT_ID,
        clientSecret: MP_CLIENT_SECRET,
        redirectUri: MP_REDIRECT_URI
    };
}

// Verificar se a loja pertence ao usuário
async function userOwnsStore(storeId, userId) {
    const result = await pool.query(
        "SELECT id FROM stores WHERE id = $1 AND user_id = $2",
        [storeId, userId]
    );

    return result.rowCount > 0;
}

// INICIAR CONEXÃO
router.post("/mercadopago/connect", authMiddleware, async (req, res) => {
    try {
        const { storeId } = req.body;

        if (!storeId) {
            return res.status(400).json({
                error: "ID da loja não informado."
            });
        }

        const ownsStore = await userOwnsStore(storeId, req.userId);

        if (!ownsStore) {
            return res.status(403).json({
                error: "Você não tem permissão para conectar esta loja."
            });
        }

        const config = getOAuthConfig();

        const state = jwt.sign(
            {
                userId: req.userId,
                storeId,
                purpose: "mercadopago-seller-oauth"
            },
            process.env.JWT_SECRET,
            {
                expiresIn: "10m",
                issuer: "catalogpro",
                audience: "mercadopago-oauth"
            }
        );

        const authorizationUrl = new URL(MP_AUTH_URL);

        authorizationUrl.searchParams.set("client_id", config.clientId);
        authorizationUrl.searchParams.set("response_type", "code");
        authorizationUrl.searchParams.set("platform_id", "mp");
        authorizationUrl.searchParams.set("state", state);
        authorizationUrl.searchParams.set("redirect_uri", config.redirectUri);

        return res.json({
            authorization_url: authorizationUrl.toString()
        });

    } catch (error) {
        console.error("Erro ao iniciar OAuth:", error.message);

        return res.status(500).json({
            error: "Não foi possível iniciar a conexão com o Mercado Pago."
        });
    }
});

// RETORNO DO MERCADO PAGO
router.get("/mercadopago/callback", async (req, res) => {
    try {
        const { code, state, error } = req.query;

        if (error) {
            return res.redirect("/?mp=cancelled");
        }

        if (!code || !state) {
            return res.redirect("/?mp=invalid");
        }

        const decoded = jwt.verify(state, process.env.JWT_SECRET, {
            issuer: "catalogpro",
            audience: "mercadopago-oauth"
        });

        if (decoded.purpose !== "mercadopago-seller-oauth") {
            return res.redirect("/?mp=invalid");
        }

        const { userId, storeId } = decoded;

        const ownsStore = await userOwnsStore(storeId, userId);

        if (!ownsStore) {
            return res.redirect("/?mp=unauthorized");
        }

        const config = getOAuthConfig();

        const tokenResponse = await axios.post(
            MP_TOKEN_URL,
            {
                client_id: config.clientId,
                client_secret: config.clientSecret,
                grant_type: "authorization_code",
                code: String(code),
                redirect_uri: config.redirectUri
            },
            {
                headers: {
                    "Content-Type": "application/json"
                },
                timeout: 15000
            }
        );

        const mpData = tokenResponse.data;

        if (
            !mpData.access_token ||
            !mpData.refresh_token ||
            !mpData.user_id
        ) {
            throw new Error("Resposta OAuth incompleta do Mercado Pago.");
        }

        // Criptografar os tokens antes de salvar
        const encryptedAccessToken = encrypt(mpData.access_token);
        const encryptedRefreshToken = encrypt(mpData.refresh_token);

        await pool.query(
            `INSERT INTO mercado_pago_connections
                (store_id, mp_user_id, access_token, refresh_token,
                 public_key, connected, updated_at)
             VALUES ($1, $2, $3, $4, $5, TRUE, NOW())
             ON CONFLICT (store_id)
             DO UPDATE SET
                mp_user_id = EXCLUDED.mp_user_id,
                access_token = EXCLUDED.access_token,
                refresh_token = EXCLUDED.refresh_token,
                public_key = EXCLUDED.public_key,
                connected = TRUE,
                updated_at = NOW()`,
            [
                storeId,
                String(mpData.user_id),
                encryptedAccessToken,
                encryptedRefreshToken,
                mpData.public_key || null
            ]
        );

        return res.redirect(
            `/store.html?id=${encodeURIComponent(storeId)}&mp=connected`
        );

    } catch (error) {
        console.error(
            "Erro no callback OAuth:",
            error.response?.data || error.message
        );

        return res.redirect("/?mp=error");
    }
});

// CONSULTAR STATUS DA CONEXÃO
router.get(
    "/mercadopago/status/:storeId",
    authMiddleware,
    async (req, res) => {
        try {
            const { storeId } = req.params;

            const ownsStore = await userOwnsStore(storeId, req.userId);

            if (!ownsStore) {
                return res.status(403).json({
                    error: "Você não tem permissão para acessar esta loja."
                });
            }

            const result = await pool.query(
                `SELECT connected, mp_user_id
                 FROM mercado_pago_connections
                 WHERE store_id = $1
                 LIMIT 1`,
                [storeId]
            );

            const connection = result.rows[0];

            return res.json({
                connected: Boolean(connection?.connected),
                mp_user_id: connection?.connected
                    ? connection.mp_user_id
                    : null
            });

        } catch (error) {
            console.error("Erro ao consultar conexão MP:", error.message);

            return res.status(500).json({
                error: "Não foi possível consultar a conexão."
            });
        }
    }
);

module.exports = router;
