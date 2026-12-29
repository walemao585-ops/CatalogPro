
const express = require("express");
const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");

const router = express.Router();

// ======================================
// LIMITES DOS PLANOS
// ======================================

const PLAN_LIMITS = {
    basico: 1,
    popular: 3,
    pro: 10
};

// ======================================
// SLUG DA LOJA
// ======================================

function createSlug(name) {
    return name
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
}

// ======================================
// VERIFICAR ASSINATURA
// ======================================

async function getUserPlan(client, userId) {
    const result = await client.query(
        `SELECT plan, status, expires_at
         FROM subscriptions
         WHERE user_id = $1
         FOR UPDATE`,
        [userId]
    );

    if (!result.rows.length) {
        return {
            active: false,
            error: "Você precisa de uma assinatura ativa para criar lojas."
        };
    }

    const subscription = result.rows[0];

    const active =
        subscription.status === "active" &&
        subscription.expires_at &&
        new Date(subscription.expires_at) > new Date();

    if (!active) {
        return {
            active: false,
            error: "Sua assinatura expirou. Renove seu plano para criar lojas."
        };
    }

    if (!Object.prototype.hasOwnProperty.call(PLAN_LIMITS, subscription.plan)) {
        return {
            active: false,
            error: "Plano inválido. Entre em contato com o suporte."
        };
    }

    return {
        active: true,
        plan: subscription.plan,
        limit: PLAN_LIMITS[subscription.plan]
    };
}

// ======================================
// CRIAR LOJA
// ======================================

router.post("/", authMiddleware, async (req, res) => {
    const client = await pool.connect();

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

        await client.query("BEGIN");

        // Impede criação simultânea acima do limite.
        await client.query(
            "SELECT pg_advisory_xact_lock(hashtext($1))",
            [`stores-user-${req.userId}`]
        );

        // Confere assinatura ativa.
        const plan = await getUserPlan(client, req.userId);

        if (!plan.active) {
            await client.query("ROLLBACK");

            return res.status(403).json({
                error: plan.error
            });
        }

        // Conta todas as lojas existentes.
        const countResult = await client.query(
            `SELECT COUNT(*)::int AS total
             FROM stores
             WHERE user_id = $1`,
            [req.userId]
        );

        const totalStores = countResult.rows[0].total;

        if (totalStores >= plan.limit) {
            await client.query("ROLLBACK");

            return res.status(403).json({
                error: `Você atingiu o limite de ${plan.limit} loja(s) do plano ${plan.plan}. Faça upgrade para criar mais.`,
                limit: plan.limit,
                total: totalStores,
                plan: plan.plan
            });
        }

        const result = await client.query(
            `INSERT INTO stores (user_id, name, slug)
             VALUES ($1, $2, $3)
             RETURNING id, name, slug, created_at`,
            [req.userId, storeName, slug]
        );

        await client.query("COMMIT");

        return res.status(201).json({
            message: "Loja criada com sucesso!",
            store: result.rows[0],
            plan: plan.plan,
            limit: plan.limit,
            total: totalStores + 1
        });

    } catch (error) {
        try {
            await client.query("ROLLBACK");
        } catch {}

        if (error.code === "23505") {
            return res.status(409).json({
                error: "Esse endereço de loja já está em uso."
            });
        }

        console.error("Erro ao criar loja:", error);

        return res.status(500).json({
            error: "Erro interno ao criar loja."
        });

    } finally {
        client.release();
    }
});

// ======================================
// LISTAR LOJAS DO USUÁRIO
// ======================================

router.get("/", authMiddleware, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT
                id,
                name,
                slug,
                discord_guild_id,
                created_at
             FROM stores
             WHERE user_id = $1
             ORDER BY created_at DESC`,
            [req.userId]
        );

        return res.json({
            stores: result.rows
        });

    } catch (error) {
        console.error("Erro ao buscar lojas:", error);

        return res.status(500).json({
            error: "Erro ao buscar lojas."
        });
    }
});

// ======================================
// RENOMEAR LOJA
// ======================================

router.put("/:id", authMiddleware, async (req, res) => {
    try {
        const { id } = req.params;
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
            `UPDATE stores
             SET name = $1, slug = $2
             WHERE id = $3 AND user_id = $4
             RETURNING id, name, slug, created_at`,
            [storeName, slug, id, req.userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        return res.json({
            message: "Loja atualizada com sucesso!",
            store: result.rows[0]
        });

    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({
                error: "Esse endereço de loja já está em uso."
            });
        }

        console.error("Erro ao atualizar loja:", error);

        return res.status(500).json({
            error: "Erro interno ao atualizar loja."
        });
    }
});

// ======================================
// VINCULAR SERVIDOR DISCORD À LOJA
// ======================================

router.put("/:id/discord", authMiddleware, async (req, res) => {
    try {
        const { id } = req.params;
        const { discord_guild_id } = req.body;

        if (
            typeof discord_guild_id !== "string" ||
            !/^\d{17,20}$/.test(discord_guild_id)
        ) {
            return res.status(400).json({
                error: "ID de servidor Discord inválido."
            });
        }

        const result = await pool.query(
            `UPDATE stores
             SET discord_guild_id = $1
             WHERE id = $2
               AND user_id = $3
             RETURNING id, name, discord_guild_id`,
            [discord_guild_id, id, req.userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        return res.json({
            message: "Servidor Discord vinculado com sucesso!",
            store: result.rows[0]
        });

    } catch (error) {
        console.error("Erro ao vincular Discord:", error);

        return res.status(500).json({
            error: "Erro ao vincular servidor Discord."
        });
    }
});

// ======================================
// EXCLUIR LOJA
// ======================================

router.delete("/:id", authMiddleware, async (req, res) => {
    const { id } = req.params;
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const storeResult = await client.query(
            `SELECT id, name
             FROM stores
             WHERE id = $1 AND user_id = $2
             FOR UPDATE`,
            [id, req.userId]
        );

        if (storeResult.rowCount === 0) {
            await client.query("ROLLBACK");

            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        await client.query(
            `UPDATE subscriptions
             SET store_id = NULL
             WHERE store_id = $1`,
            [id]
        );

        const deleteResult = await client.query(
            `DELETE FROM stores
             WHERE id = $1 AND user_id = $2
             RETURNING id, name`,
            [id, req.userId]
        );

        if (deleteResult.rowCount === 0) {
            throw new Error("Não foi possível excluir a loja.");
        }

        await client.query("COMMIT");

        return res.json({
            success: true,
            message: "Loja excluída com sucesso!",
            store: deleteResult.rows[0]
        });

    } catch (error) {
        try {
            await client.query("ROLLBACK");
        } catch {}

        console.error("ERRO AO EXCLUIR LOJA:", error);

        return res.status(500).json({
            error: "Erro ao excluir loja. Verifique os registros vinculados."
        });

    } finally {
        client.release();
    }
});

// ======================================
// CATÁLOGO PÚBLICO
// ======================================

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
