
const express = require("express");
const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");

const router = express.Router();

// ======================================
// LIMITES DOS PLANOS
// ======================================

const PLAN_LIMITS = {
    basico: 10,
    popular: 50,
    pro: Infinity
};

// ======================================
// VERIFICAR ASSINATURA E LIMITE
// ======================================

async function getUserPlan(client, userId) {
    const result = await client.query(
        `SELECT plan, status, expires_at
         FROM subscriptions
         WHERE user_id = $1`,
        [userId]
    );

    if (!result.rows.length) {
        return {
            active: false,
            error: "Você precisa de uma assinatura ativa para cadastrar produtos."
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
            error: "Sua assinatura não está ativa. Renove seu plano para cadastrar produtos."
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
// CADASTRAR PRODUTO
// ======================================

router.post("/:storeId", authMiddleware, async (req, res) => {
    const client = await pool.connect();

    try {
        const {
            name,
            description,
            price,
            image_url,
            download_url,
            stock
        } = req.body;

        const { storeId } = req.params;

        if (typeof name !== "string" || name.trim().length < 2) {
            return res.status(400).json({
                error: "Nome do produto inválido."
            });
        }

        const parsedPrice = Number(price);
        const parsedStock = stock === undefined ? 0 : Number(stock);

        if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
            return res.status(400).json({
                error: "Preço inválido."
            });
        }

        if (!Number.isInteger(parsedStock) || parsedStock < 0) {
            return res.status(400).json({
                error: "Estoque inválido."
            });
        }

        await client.query("BEGIN");

        // Evita cadastros simultâneos ultrapassarem o limite.
        await client.query(
            "SELECT pg_advisory_xact_lock(hashtext($1))",
            [`products-store-${storeId}`]
        );

        // Verifica se a loja pertence ao usuário.
        const store = await client.query(
            `SELECT id
             FROM stores
             WHERE id = $1 AND user_id = $2`,
            [storeId, req.userId]
        );

        if (store.rows.length === 0) {
            await client.query("ROLLBACK");

            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        // Verifica assinatura ativa e limite do plano.
        const plan = await getUserPlan(client, req.userId);

        if (!plan.active) {
            await client.query("ROLLBACK");

            return res.status(403).json({
                error: plan.error
            });
        }

        // Conta todos os produtos, inclusive os inativos.
        const countResult = await client.query(
            `SELECT COUNT(*)::int AS total
             FROM products
             WHERE store_id = $1`,
            [storeId]
        );

        const totalProducts = countResult.rows[0].total;

        if (totalProducts >= plan.limit) {
            await client.query("ROLLBACK");

            return res.status(403).json({
                error: plan.limit === Infinity
                    ? "Não foi possível cadastrar o produto."
                    : `Você atingiu o limite de ${plan.limit} produtos do plano ${plan.plan}. Faça upgrade para cadastrar mais.`,
                limit: plan.limit,
                total: totalProducts,
                plan: plan.plan
            });
        }

        const result = await client.query(
            `INSERT INTO products
                (store_id, name, description, price, image_url, download_url, stock)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING id, name, description, price,
                       image_url, stock, active, created_at`,
            [
                storeId,
                name.trim(),
                description || null,
                parsedPrice,
                image_url || null,
                download_url || null,
                parsedStock
            ]
        );

        await client.query("COMMIT");

        return res.status(201).json({
            message: "Produto cadastrado com sucesso!",
            product: result.rows[0],
            plan: plan.plan,
            limit: plan.limit === Infinity ? null : plan.limit,
            total: totalProducts + 1
        });

    } catch (error) {
        try {
            await client.query("ROLLBACK");
        } catch {}

        console.error("Erro ao cadastrar produto:", error.message);

        return res.status(500).json({
            error: "Erro interno ao cadastrar produto."
        });

    } finally {
        client.release();
    }
});

// ======================================
// LISTAR PRODUTOS DA LOJA
// ======================================

router.get("/:storeId", authMiddleware, async (req, res) => {
    try {
        const { storeId } = req.params;

        const result = await pool.query(
            `SELECT
                p.id,
                p.name,
                p.description,
                p.price,
                p.image_url,
                p.stock,
                p.active,
                p.created_at
             FROM products p
             INNER JOIN stores s ON s.id = p.store_id
             WHERE p.store_id = $1
               AND s.user_id = $2
             ORDER BY p.created_at DESC`,
            [storeId, req.userId]
        );

        return res.json({
            products: result.rows
        });

    } catch (error) {
        console.error("Erro ao listar produtos:", error.message);

        return res.status(500).json({
            error: "Erro interno ao listar produtos."
        });
    }
});

// ======================================
// EDITAR PRODUTO
// ======================================

router.put("/:storeId/:productId", authMiddleware, async (req, res) => {
    try {
        const {
            storeId,
            productId
        } = req.params;

        const {
            name,
            description,
            price,
            image_url,
            download_url,
            stock,
            active
        } = req.body;

        if (
            typeof name !== "string" ||
            name.trim().length < 2 ||
            !Number.isFinite(Number(price)) ||
            Number(price) < 0 ||
            !Number.isInteger(Number(stock)) ||
            Number(stock) < 0 ||
            typeof active !== "boolean"
        ) {
            return res.status(400).json({
                error: "Dados inválidos para atualizar o produto."
            });
        }

        const result = await pool.query(
            `UPDATE products p
             SET name = $1,
                 description = $2,
                 price = $3,
                 image_url = $4,
                 download_url = $5,
                 stock = $6,
                 active = $7
             FROM stores s
             WHERE p.id = $8
               AND p.store_id = s.id
               AND p.store_id = $9
               AND s.user_id = $10
             RETURNING
                p.id,
                p.name,
                p.description,
                p.price,
                p.image_url,
                p.stock,
                p.active`,
            [
                name.trim(),
                description || null,
                Number(price),
                image_url || null,
                download_url || null,
                Number(stock),
                active,
                productId,
                storeId,
                req.userId
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: "Produto não encontrado."
            });
        }

        return res.json({
            message: "Produto atualizado com sucesso!",
            product: result.rows[0]
        });

    } catch (error) {
        console.error("Erro ao atualizar produto:", error.message);

        return res.status(500).json({
            error: "Erro interno ao atualizar produto."
        });
    }
});

// ======================================
// EXCLUIR PRODUTO
// ======================================

router.delete("/:storeId/:productId", authMiddleware, async (req, res) => {
    try {
        const {
            storeId,
            productId
        } = req.params;

        const result = await pool.query(
            `DELETE FROM products p
             USING stores s
             WHERE p.id = $1
               AND p.store_id = s.id
               AND p.store_id = $2
               AND s.user_id = $3
             RETURNING p.id`,
            [productId, storeId, req.userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: "Produto não encontrado."
            });
        }

        return res.json({
            message: "Produto excluído com sucesso!"
        });

    } catch (error) {
        console.error("Erro ao excluir produto:", error.message);

        return res.status(500).json({
            error: "Erro interno ao excluir produto."
        });
    }
});

module.exports = router;
