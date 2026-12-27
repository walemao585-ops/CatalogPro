const express = require("express");
const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");

const router = express.Router();

function createSlug(name) {
    return name
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
}

router.post("/", authMiddleware, async (req, res) => {
    try {
        const { name } = req.body;

        if (typeof name !== "string" || name.trim().length < 2) {
            return res.status(400).json({
                error: "O nome da loja precisa ter pelo menos 2 caracteres."
            });
        }

        const storeName = name.trim();
        const slug = createSlug(storeName);

        if (!slug) {
            return res.status(400).json({
                error: "Nome de loja inválido."
            });
        }

        const result = await pool.query(
            `INSERT INTO stores (user_id, name, slug)
             VALUES ($1, $2, $3)
             RETURNING id, name, slug, created_at`,
            [req.userId, storeName, slug]
        );

        return res.status(201).json({
            message: "Loja criada com sucesso!",
            store: result.rows[0]
        });

    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({
                error: "Esse endereço de loja já está em uso."
            });
        }

        console.error("Erro ao criar loja:", error.message);

        return res.status(500).json({
            error: "Erro interno ao criar loja."
        });
    }
});

router.get("/", authMiddleware, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT id, name, slug, created_at
             FROM stores
             WHERE user_id = $1
             ORDER BY created_at DESC`,
            [req.userId]
        );

        return res.json({
            stores: result.rows
        });

    } catch (error) {
        console.error("Erro ao buscar lojas:", error.message);

        return res.status(500).json({
            error: "Erro ao buscar lojas."
        });
    }
});

// CATÁLOGO PÚBLICO DE UMA LOJA

router.get("/public/:slug", async (req, res) => {
    try {
        const { slug } = req.params;

        const storeResult = await pool.query(
            `SELECT id, name, slug
             FROM stores
             WHERE slug = $1`,
            [slug]
        );

        if (storeResult.rows.length === 0) {
            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        const store = storeResult.rows[0];

        const productsResult = await pool.query(
            `SELECT id, name, description, price, image_url, stock
             FROM products
             WHERE store_id = $1
             AND active = TRUE
             ORDER BY created_at DESC`,
            [store.id]
        );

        return res.json({
            store,
            products: productsResult.rows
        });

    } catch (error) {
        console.error("Erro no catálogo público:", error);

        return res.status(500).json({
            error: "Erro ao carregar catálogo."
        });
    }
});

module.exports = router;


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
