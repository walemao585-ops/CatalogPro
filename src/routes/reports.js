
const express = require("express");
const router = express.Router();

const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");

// ======================================
// VALIDAR ACESSO À LOJA
// ======================================

async function validateStore(storeId, userId) {
    const result = await pool.query(
        `SELECT id, name
         FROM stores
         WHERE id = $1 AND user_id = $2`,
        [storeId, userId]
    );

    return result.rows[0] || null;
}

// ======================================
// BUSCAR RELATÓRIO DE HOJE
// FUSO HORÁRIO: AMERICA/SAO_PAULO
// ======================================

router.get("/", authMiddleware, async (req, res) => {
    try {
        const { storeId } = req.query;

        if (!storeId) {
            return res.status(400).json({
                error: "Selecione uma loja."
            });
        }

        const store = await validateStore(storeId, req.userId);

        if (!store) {
            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        // Data atual de Brasília
        const dateResult = await pool.query(`
            SELECT
                TO_CHAR(
                    NOW() AT TIME ZONE 'America/Sao_Paulo',
                    'YYYY-MM-DD'
                ) AS today
        `);

        const today = dateResult.rows[0].today;

        // Limites do dia atual em Brasília.
        // O início é inclusivo e o próximo dia é exclusivo.
        const dayRange = `
            WITH day_range AS (
                SELECT
                    (
                        (NOW() AT TIME ZONE 'America/Sao_Paulo')::date
                        ::timestamp
                        AT TIME ZONE 'America/Sao_Paulo'
                    ) AS start_at,

                    (
                        (
                            (NOW() AT TIME ZONE 'America/Sao_Paulo')::date + 1
                        )::timestamp
                        AT TIME ZONE 'America/Sao_Paulo'
                    ) AS end_at
            )
        `;

        // ======================================
        // VENDAS APROVADAS DE HOJE
        // ======================================

        const salesResult = await pool.query(
            `${dayRange}
             SELECT
                o.id,
                o.product_name,
                o.price,
                o.created_at
             FROM orders o
             CROSS JOIN day_range d
             WHERE o.store_id = $1
               AND o.status = 'approved'
               AND o.created_at >= d.start_at
               AND o.created_at < d.end_at
             ORDER BY o.created_at DESC`,
            [storeId]
        );

        // ======================================
        // DESPESAS DE HOJE
        // ======================================

        const expensesResult = await pool.query(
            `${dayRange}
             SELECT
                e.id,
                e.description,
                e.amount,
                e.category,
                e.created_at
             FROM expenses e
             CROSS JOIN day_range d
             WHERE e.store_id = $1
               AND e.created_at >= d.start_at
               AND e.created_at < d.end_at
             ORDER BY e.created_at DESC`,
            [storeId]
        );

        const sales = salesResult.rows;
        const expenses = expensesResult.rows;

        // ======================================
        // CALCULAR TOTAIS
        // ======================================

        const income = sales.reduce(
            (total, sale) => total + Number(sale.price),
            0
        );

        const totalExpenses = expenses.reduce(
            (total, expense) => total + Number(expense.amount),
            0
        );

        // ======================================
        // HISTÓRICO DO DIA
        // ======================================

        const transactions = [
            ...sales.map(sale => ({
                type: "income",
                description: sale.product_name,
                category: "Venda",
                amount: Number(sale.price),
                created_at: sale.created_at
            })),

            ...expenses.map(expense => ({
                type: "expense",
                description: expense.description,
                category: expense.category,
                amount: Number(expense.amount),
                created_at: expense.created_at
            }))
        ].sort(
            (a, b) =>
                new Date(b.created_at) - new Date(a.created_at)
        );

        // ======================================
        // GRÁFICO DO DIA
        // ======================================

        const chart = transactions.length
            ? [{
                date: today.slice(5).split("-").reverse().join("/"),
                income,
                expenses: totalExpenses
            }]
            : [];

        // ======================================
        // RESPOSTA
        // ======================================

        res.json({
            store: {
                id: store.id,
                name: store.name
            },

            date: today,

            period: {
                startDate: today,
                endDate: today
            },

            summary: {
                income,
                expenses: totalExpenses,
                balance: income - totalExpenses,
                salesCount: sales.length,
                expensesCount: expenses.length
            },

            chart,
            transactions
        });

    } catch (error) {
        console.error("Erro ao gerar relatório:", error);

        res.status(500).json({
            error: "Erro ao gerar relatório."
        });
    }
});

// ======================================
// REGISTRAR DESPESA
// ======================================

router.post("/expenses", authMiddleware, async (req, res) => {
    try {
        const {
            storeId,
            description,
            amount,
            category = "Geral"
        } = req.body;

        if (
            !storeId ||
            typeof description !== "string" ||
            description.trim().length < 2
        ) {
            return res.status(400).json({
                error: "Informe a loja e uma descrição válida."
            });
        }

        const numericAmount = Number(amount);

        if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
            return res.status(400).json({
                error: "Informe um valor válido."
            });
        }

        const store = await validateStore(storeId, req.userId);

        if (!store) {
            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        const result = await pool.query(
            `INSERT INTO expenses
                (store_id, description, amount, category)
             VALUES ($1, $2, $3, $4)
             RETURNING id, description, amount, category, created_at`,
            [
                storeId,
                description.trim(),
                numericAmount,
                String(category).slice(0, 80)
            ]
        );

        res.status(201).json({
            message: "Despesa registrada com sucesso!",
            expense: result.rows[0]
        });

    } catch (error) {
        console.error("Erro ao registrar despesa:", error);

        res.status(500).json({
            error: "Erro ao registrar despesa."
        });
    }
});

module.exports = router;
