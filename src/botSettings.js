
const express = require("express");
const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");

const router = express.Router();

// Verifica se a loja pertence ao usuário
async function userOwnsStore(storeId, userId) {
    const result = await pool.query(
        `SELECT id FROM stores
         WHERE id = $1 AND user_id = $2`,
        [storeId, userId]
    );

    return result.rows.length > 0;
}

// CARREGAR CONFIGURAÇÕES
router.get("/:storeId", authMiddleware, async (req, res) => {
    try {
        const { storeId } = req.params;

        if (!await userOwnsStore(storeId, req.userId)) {
            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        const result = await pool.query(
            `SELECT ticket_name,
                    welcome_message,
                    support_channel_id,
                    log_channel_id,
                    admin_role_id
             FROM bot_settings
             WHERE store_id = $1`,
            [storeId]
        );

        return res.json({
            settings: result.rows[0] || {
                ticket_name: "compra",
                welcome_message: "Bem-vindo! Como podemos ajudar?",
                support_channel_id: "",
                log_channel_id: "",
                admin_role_id: ""
            }
        });

    } catch (error) {
        console.error("Erro ao carregar configurações do bot:", error);

        return res.status(500).json({
            error: "Erro ao carregar configurações."
        });
    }
});

// SALVAR CONFIGURAÇÕES
router.put("/:storeId", authMiddleware, async (req, res) => {
    try {
        const { storeId } = req.params;

        const {
            ticket_name,
            welcome_message,
            support_channel_id,
            log_channel_id,
            admin_role_id
        } = req.body;

        if (!await userOwnsStore(storeId, req.userId)) {
            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        if (
            typeof ticket_name !== "string" ||
            ticket_name.trim().length < 2 ||
            ticket_name.trim().length > 50
        ) {
            return res.status(400).json({
                error: "O nome dos tickets deve ter entre 2 e 50 caracteres."
            });
        }

        if (
            typeof welcome_message !== "string" ||
            welcome_message.length > 2000
        ) {
            return res.status(400).json({
                error: "Mensagem de boas-vindas inválida."
            });
        }

        const channelIds = [
            support_channel_id,
            log_channel_id,
            admin_role_id
        ];

        if (channelIds.some(value =>
            value != null &&
            value !== "" &&
            (typeof value !== "string" || !/^\d{17,20}$/.test(value))
        )) {
            return res.status(400).json({
                error: "Um dos IDs informados é inválido."
            });
        }

        const result = await pool.query(
            `INSERT INTO bot_settings (
                store_id,
                ticket_name,
                welcome_message,
                support_channel_id,
                log_channel_id,
                admin_role_id,
                updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
            ON CONFLICT (store_id)
            DO UPDATE SET
                ticket_name = EXCLUDED.ticket_name,
                welcome_message = EXCLUDED.welcome_message,
                support_channel_id = EXCLUDED.support_channel_id,
                log_channel_id = EXCLUDED.log_channel_id,
                admin_role_id = EXCLUDED.admin_role_id,
                updated_at = CURRENT_TIMESTAMP
            RETURNING *`,
            [
                storeId,
                ticket_name.trim(),
                welcome_message,
                support_channel_id || null,
                log_channel_id || null,
                admin_role_id || null
            ]
        );

        return res.json({
            message: "Configurações salvas com sucesso!",
            settings: result.rows[0]
        });

    } catch (error) {
        console.error("Erro ao salvar configurações do bot:", error);

        return res.status(500).json({
            error: "Erro ao salvar configurações."
        });
    }
});

module.exports = router;
