const express = require("express");
const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");

const router = express.Router();

// CADASTRAR PRODUTO
router.post("/:storeId", authMiddleware, async (req, res) => {
    try {
        const { name, description, price, image_url, download_url, stock } = req.body;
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

        const store = await pool.query(
            "SELECT id FROM stores WHERE id = $1 AND user_id = $2",
            [storeId, req.userId]
        );

        if (store.rows.length === 0) {
            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        const result = await pool.query(
            `INSERT INTO products
            (store_id, name, description, price, image_url, download_url, stock)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING id, name, description, price, image_url, stock, active, created_at`,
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

        return res.status(201).json({
            message: "Produto cadastrado com sucesso!",
            product: result.rows[0]
        });

    } catch (error) {
        console.error("Erro ao cadastrar produto:", error.message);

        return res.status(500).json({
            error: "Erro interno ao cadastrar produto."
        });
    }
});

// LISTAR PRODUTOS DA LOJA
router.get("/:storeId", authMiddleware, async (req, res) => {
    try {
        const { storeId } = req.params;

        const result = await pool.query(
            `SELECT p.id, p.name, p.description, p.price,
                    p.image_url, p.stock, p.active, p.created_at
             FROM products p
             INNER JOIN stores s ON s.id = p.store_id
             WHERE p.store_id = $1 AND s.user_id = $2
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


// EDITAR PRODUTO
router.put("/:storeId/:productId", authMiddleware, async (req, res) => {
    try {
        const { storeId, productId } = req.params;
        const { name, description, price, image_url, download_url, stock, active } = req.body;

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
             RETURNING p.id, p.name, p.description, p.price,
                       p.image_url, p.stock, p.active`,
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


// EXCLUIR PRODUTO
router.delete("/:storeId/:productId", authMiddleware, async (req, res) => {
    try {
        const { storeId, productId } = req.params;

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