
const axios = require("axios");
const crypto = require("crypto");
const pool = require("../database/connection");
const { decrypt } = require("../utils/encryption");

const MP_API = "https://api.mercadopago.com";

async function getStoreAccessToken(storeId) {
    const result = await pool.query(
        `SELECT access_token, connected
         FROM mercado_pago_connections
         WHERE store_id = $1
         LIMIT 1`,
        [storeId]
    );

    const connection = result.rows[0];

    if (!connection || !connection.connected) {
        throw new Error("Esta loja não possui Mercado Pago conectado.");
    }

    return decrypt(connection.access_token);
}

async function gerarPix(storeId, titulo, preco, orderId) {
    const accessToken = await getStoreAccessToken(storeId);

    const response = await axios.post(
        `${MP_API}/v1/payments`,
        {
            transaction_amount: Number(preco),
            description: String(titulo).substring(0, 250),
            payment_method_id: "pix",
            payer: {
                email: "comprador@discordvendas.com",
                first_name: "Cliente",
                last_name: "Discord"
            },
            external_reference: String(orderId)
        },
        {
            headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json",
                "X-Idempotency-Key": crypto.randomUUID()
            },
            timeout: 20000
        }
    );

    const transaction =
        response.data.point_of_interaction?.transaction_data;

    if (!response.data.id || !transaction?.qr_code) {
        throw new Error("Mercado Pago não retornou os dados do Pix.");
    }

    return {
        id: response.data.id,
        copiaECola: transaction.qr_code,
        qrCodeBase64: transaction.qr_code_base64 || null,
        ticketUrl: transaction.ticket_url || null,
        status: response.data.status
    };
}

async function verificarStatusPix(storeId, paymentId) {
    const accessToken = await getStoreAccessToken(storeId);

    const response = await axios.get(
        `${MP_API}/v1/payments/${encodeURIComponent(paymentId)}`,
        {
            headers: {
                Authorization: `Bearer ${accessToken}`
            },
            timeout: 15000
        }
    );

    return response.data.status;
}

module.exports = {
    gerarPix,
    verificarStatusPix
};
