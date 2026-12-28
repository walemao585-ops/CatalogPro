
const express = require("express");
const axios = require("axios");
const crypto = require("crypto");
const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");

const router = express.Router();

const DISCORD_API = "https://discord.com/api/v10";

function hash(value) {
    return crypto.createHash("sha256").update(value).digest("hex");
}

function createRandomToken() {
    return crypto.randomBytes(32).toString("hex");
}

function getDiscordConfig() {
    const {
        DISCORD_CLIENT_ID,
        DISCORD_CLIENT_SECRET,
        DISCORD_REDIRECT_URI
    } = process.env;

    if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET || !DISCORD_REDIRECT_URI) {
        throw new Error("Configuração OAuth do Discord incompleta.");
    }

    return {
        clientId: DISCORD_CLIENT_ID,
        clientSecret: DISCORD_CLIENT_SECRET,
        redirectUri: DISCORD_REDIRECT_URI
    };
}

// Inicia a autorização do Discord
router.post("/connect", authMiddleware, async (req, res) => {
    try {
        const { storeId } = req.body;

        if (!storeId) {
            return res.status(400).json({
                error: "Selecione uma loja primeiro."
            });
        }

        const storeResult = await pool.query(
            "SELECT id FROM stores WHERE id = $1 AND user_id = $2",
            [storeId, req.userId]
        );

        if (storeResult.rows.length === 0) {
            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        const config = getDiscordConfig();
        const state = createRandomToken();
        const stateHash = hash(state);

        await pool.query(
            `INSERT INTO discord_oauth_states
             (state_hash, user_id, store_id, expires_at)
             VALUES ($1, $2, $3, NOW() + INTERVAL '10 minutes')`,
            [stateHash, req.userId, storeId]
        );

        const params = new URLSearchParams({
            client_id: config.clientId,
            redirect_uri: config.redirectUri,
            response_type: "code",
            scope: "identify guilds bot applications.commands",
            permissions: "116752",
            integration_type: "0",
            state
         });

        return res.json({
            authorizationUrl:
                `https://discord.com/oauth2/authorize?${params.toString()}`
        });

    } catch (error) {
        console.error("Discord connect error:", error.message);

        return res.status(500).json({
            error: "Não foi possível iniciar a conexão com Discord."
        });
    }
});

// Retorno do Discord
router.get("/callback", async (req, res) => {
    const frontendUrl = process.env.APP_URL;

    try {
        const { code, state, error } = req.query;

        if (error) {
            return res.redirect(`${frontendUrl}/?discord=cancelled`);
        }

        if (!code || !state || typeof state !== "string") {
            return res.redirect(`${frontendUrl}/?discord=invalid`);
        }

        const stateHash = hash(state);

        // Consome o state uma única vez
        const stateResult = await pool.query(
            `DELETE FROM discord_oauth_states
             WHERE state_hash = $1
               AND expires_at > NOW()
             RETURNING user_id, store_id`,
            [stateHash]
        );

        if (stateResult.rows.length === 0) {
            return res.redirect(`${frontendUrl}/?discord=expired`);
        }

        const { user_id, store_id } = stateResult.rows[0];
        const config = getDiscordConfig();

        // Troca o código temporário pelo token OAuth
        const tokenResponse = await axios.post(
            `${DISCORD_API}/oauth2/token`,
            new URLSearchParams({
                client_id: config.clientId,
                client_secret: config.clientSecret,
                grant_type: "authorization_code",
                code,
                redirect_uri: config.redirectUri
            }),
            {
                headers: {
                    "Content-Type": "application/x-www-form-urlencoded"
                }
            }
        );

        const accessToken = tokenResponse.data.access_token;

        const [userResponse, guildResponse] = await Promise.all([
            axios.get(`${DISCORD_API}/users/@me`, {
                headers: { Authorization: `Bearer ${accessToken}` }
            }),
            axios.get(`${DISCORD_API}/users/@me/guilds`, {
                headers: { Authorization: `Bearer ${accessToken}` }
            })
        ]);

        const manageableGuilds = guildResponse.data
            .filter(guild => {
                const permissions = BigInt(guild.permissions || "0");
                const manageGuild = (permissions & 0x20n) === 0x20n;
                const administrator = (permissions & 0x8n) === 0x8n;

                return manageGuild || administrator || guild.owner === true;
            })
            .map(guild => ({
                id: guild.id,
                name: guild.name,
                icon: guild.icon
            }));

        const session = createRandomToken();

        await pool.query(
            `INSERT INTO discord_oauth_sessions
             (session_hash, user_id, store_id, discord_user_id,
              discord_username, guilds, expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, NOW() + INTERVAL '10 minutes')`,
            [
                hash(session),
                user_id,
                store_id,
                userResponse.data.id,
                userResponse.data.username,
                JSON.stringify(manageableGuilds)
            ]
        );

        return res.redirect(
            `${frontendUrl}/?discord=authorized&session=${encodeURIComponent(session)}`
        );

    } catch (error) {
        console.error(
            "Discord callback error:",
            error.response?.data || error.message
        );

        return res.redirect(`${frontendUrl}/?discord=error`);
    }
});

// Consulta os servidores encontrados
router.get("/guilds", authMiddleware, async (req, res) => {
    try {
        const { session } = req.query;

        if (!session || typeof session !== "string") {
            return res.status(400).json({
                error: "Sessão de autorização inválida."
            });
        }

        const result = await pool.query(
            `SELECT guilds
             FROM discord_oauth_sessions
             WHERE session_hash = $1
               AND user_id = $2
               AND expires_at > NOW()`,
            [hash(session), req.userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: "Autorização expirada ou inválida."
            });
        }

        return res.json({
            guilds: result.rows[0].guilds
        });

    } catch (error) {
        console.error("Discord guilds error:", error.message);

        return res.status(500).json({
            error: "Não foi possível carregar os servidores."
        });
    }
});

// Seleciona o servidor para a loja
router.post("/select", authMiddleware, async (req, res) => {
    const client = await pool.connect();

    try {
        const { session, guildId } = req.body;

        if (
            !session ||
            typeof session !== "string" ||
            !guildId ||
            typeof guildId !== "string"
        ) {
            return res.status(400).json({
                error: "Dados de seleção inválidos."
            });
        }

        await client.query("BEGIN");

        const sessionResult = await client.query(
            `SELECT store_id, guilds
             FROM discord_oauth_sessions
             WHERE session_hash = $1
               AND user_id = $2
               AND expires_at > NOW()
             FOR UPDATE`,
            [hash(session), req.userId]
        );

        if (sessionResult.rows.length === 0) {
            await client.query("ROLLBACK");

            return res.status(404).json({
                error: "Autorização expirada ou inválida."
            });
        }

        const oauthSession = sessionResult.rows[0];

        const selectedGuild = oauthSession.guilds.find(
            guild => guild.id === guildId
        );

        if (!selectedGuild) {
            await client.query("ROLLBACK");

            return res.status(403).json({
                error: "Você não tem permissão para selecionar esse servidor."
            });
        }

        // Confirma que a loja continua pertencendo ao usuário
        const storeResult = await client.query(
            `SELECT id
             FROM stores
             WHERE id = $1 AND user_id = $2
             FOR UPDATE`,
            [oauthSession.store_id, req.userId]
        );

        if (storeResult.rows.length === 0) {
            await client.query("ROLLBACK");

            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        // Confirma que o bot está instalado no servidor
        console.log("Verificando servidor:", guildId);
        console.log("Token do bot configurado:", !!process.env.DISCORD_BOT_TOKEN);
        const botCheck = await axios.get(
            `${DISCORD_API}/guilds/${encodeURIComponent(guildId)}`,
            {
                headers: {
                    Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}`
                }
            }
        );

        if (!botCheck.data?.id || botCheck.data.id !== guildId) {
            await client.query("ROLLBACK");

            return res.status(400).json({
                error: "Não foi possível confirmar o bot nesse servidor."
            });
        }

        await client.query(
            `UPDATE stores
             SET discord_guild_id = $1
             WHERE id = $2 AND user_id = $3`,
            [guildId, oauthSession.store_id, req.userId]
        );

        // Sessão de seleção consumida
        await client.query(
            "DELETE FROM discord_oauth_sessions WHERE session_hash = $1",
            [hash(session)]
        );

        await client.query("COMMIT");

        return res.json({
            success: true,
            message: `Servidor ${selectedGuild.name} conectado com sucesso.`,
            guild: selectedGuild
        });

    } catch (error) {
        await client.query("ROLLBACK");

        console.error(
            "Discord select error:",
            error.response?.data || error.message
        );

        if (error.code === "23505") {
            return res.status(409).json({
                error: "Esse servidor já está conectado a outra loja."
            });
        }

        if (error.response?.status === 403 || error.response?.status === 404) {
    console.error("RESPOSTA ORIGINAL DO DISCORD:", {
        status: error.response.status,
        data: error.response.data,
        guildId: req.body.guildId
    });

    return res.status(400).json({
        error: "Falha ao verificar o acesso do bot.",
        discordStatus: error.response.status,
        discordError: error.response.data
    });
}

        return res.status(500).json({
            error: "Não foi possível conectar o servidor."
        });

    } finally {
        client.release();
    }
});

module.exports = router;
