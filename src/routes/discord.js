
const express = require("express");
const axios = require("axios");
const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");

const router = express.Router();

const DISCORD_API = "https://discord.com/api/v10";

// ======================================
// CONECTAR SERVIDOR À LOJA
// ======================================

router.post("/connect", authMiddleware, async (req, res) => {
    try {
        const { storeId, guildId } = req.body || {};

        // Validar os dados recebidos
        if (!storeId || typeof storeId !== "string") {
            return res.status(400).json({
                error: "Selecione uma loja."
            });
        }

        if (
            typeof guildId !== "string" ||
            !/^\d{17,20}$/.test(guildId)
        ) {
            return res.status(400).json({
                error: "Informe um ID de servidor Discord válido."
            });
        }

        const botToken = process.env.DISCORD_BOT_TOKEN;

        if (!botToken) {
            console.error("DISCORD_BOT_TOKEN não configurado.");

            return res.status(500).json({
                error: "Configuração do bot Discord incompleta."
            });
        }

        // Confirmar que a loja pertence ao usuário
        const storeResult = await pool.query(
            `SELECT id, name
             FROM stores
             WHERE id = $1
               AND user_id = $2`,
            [storeId, req.userId]
        );

        if (!storeResult.rows.length) {
            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        // Confirmar que o bot está no servidor
        let guildResponse;

        try {
            guildResponse = await axios.get(
                `${DISCORD_API}/guilds/${guildId}`,
                {
                    headers: {
                        Authorization: `Bot ${botToken}`
                    },
                    timeout: 10000
                }
            );
        } catch (error) {
            if (
                error.response?.status === 403 ||
                error.response?.status === 404
            ) {
                return res.status(400).json({
                    error: "O bot não está nesse servidor ou não tem acesso a ele."
                });
            }

            throw error;
        }

        if (guildResponse.data?.id !== guildId) {
            return res.status(400).json({
                error: "Não foi possível confirmar o servidor Discord."
            });
        }

        // Impedir que outro estabelecimento use o mesmo servidor
        const existingGuild = await pool.query(
            `SELECT id
             FROM stores
             WHERE discord_guild_id = $1
               AND id <> $2`,
            [guildId, storeId]
        );

        if (existingGuild.rows.length) {
            return res.status(409).json({
                error: "Esse servidor Discord já está conectado a outra loja."
            });
        }

        // Salvar conexão
        const updateResult = await pool.query(
            `UPDATE stores
             SET discord_guild_id = $1
             WHERE id = $2
               AND user_id = $3
             RETURNING id, name, discord_guild_id`,
            [guildId, storeId, req.userId]
        );

        if (!updateResult.rows.length) {
            return res.status(500).json({
                error: "Não foi possível salvar a conexão."
            });
        }

        const connectedStore = updateResult.rows[0];

        console.log("========== DISCORD CONECTADO ==========");
        console.log("Loja:", connectedStore.name);
        console.log("Loja ID:", connectedStore.id);
        console.log("Servidor ID:", connectedStore.discord_guild_id);

        return res.json({
            success: true,
            message: "Servidor Discord conectado com sucesso!",
            store: connectedStore
        });

    } catch (error) {
        console.error(
            "Erro ao conectar Discord:",
            error.response?.data || error.message
        );

        if (error.code === "23505") {
            return res.status(409).json({
                error: "Esse servidor já está conectado a outra loja."
            });
        }

        return res.status(500).json({
            error: "Erro interno ao conectar o servidor Discord."
        });
    }
});

// ======================================
// DESCONECTAR SERVIDOR DA LOJA
// ======================================

router.post("/disconnect", authMiddleware, async (req, res) => {
    try {
        const { storeId } = req.body || {};

        if (!storeId) {
            return res.status(400).json({
                error: "Selecione uma loja."
            });
        }

        const result = await pool.query(
            `UPDATE stores
             SET discord_guild_id = NULL
             WHERE id = $1
               AND user_id = $2
             RETURNING id, name`,
            [storeId, req.userId]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        console.log(
            "Discord desconectado da loja:",
            result.rows[0].name
        );

        return res.json({
            success: true,
            message: "Servidor Discord desconectado."
        });

    } catch (error) {
        console.error("Erro ao desconectar Discord:", error.message);

        return res.status(500).json({
            error: "Não foi possível desconectar o servidor."
        });
    }
});

module.exports = router;
