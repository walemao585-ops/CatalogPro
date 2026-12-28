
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

// ======================================
// CRIAR LOJA
// ======================================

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

        console.error("Erro ao criar loja:", error);

        return res.status(500).json({
            error: "Erro interno ao criar loja."
        });
    }
});

// ======================================
// LISTAR LOJAS DO USUÁRIO
// ======================================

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
// EXCLUIR LOJA
// ======================================

router.delete("/:id", authMiddleware, async (req, res) => {
    try {
        const { id } = req.params;

        const result = await pool.query(
            `DELETE FROM stores
             WHERE id = $1 AND user_id = $2
             RETURNING id, name`,
            [id, req.userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        return res.json({
            message: "Loja excluída com sucesso!",
            store: result.rows[0]
        });

    } catch (error) {
        if (error.code === "23503") {
            return res.status(409).json({
                error: "Não foi possível excluir esta loja porque existem dados vinculados a ela."
            });
        }

        console.error("Erro ao excluir loja:", error);

        return res.status(500).json({
            error: "Erro interno ao excluir loja."
        });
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
