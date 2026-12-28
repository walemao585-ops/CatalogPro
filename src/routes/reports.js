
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
// CALCULAR PERÍODO
// ======================================

function getDateRange(period, startDate, endDate) {
    const today = new Date().toLocaleDateString("en-CA", {
        timeZone: "America/Sao_Paulo"
    });

    if (period === "custom") {
        if (
            !/^\d{4}-\d{2}-\d{2}$/.test(startDate || "") ||
            !/^\d{4}-\d{2}-\d{2}$/.test(endDate || "")
        ) {
            throw new Error("Informe datas válidas.");
        }

        if (startDate > endDate) {
            throw new Error("Data inicial inválida.");
        }

        return {
            startDate,
            endDate
        };
    }

    const days = period === "7d" ? 7 : period === "30d" ? 30 : 1;

    const start = new Date(`${today}T12:00:00Z`);
    start.setUTCDate(start.getUTCDate() - (days - 1));

    return {
        startDate: start.toISOString().slice(0, 10),
        endDate: today
    };
}

// ======================================
// BUSCAR RELATÓRIO
// ======================================

router.get("/", authMiddleware, async (req, res) => {
    try {
        const { storeId, period = "today", startDate, endDate } = req.query;

        if (!storeId) {
            return res.status(400).json({
                error: "Selecione uma loja."
            });
        }

        if (!["today", "7d", "30d", "custom"].includes(period)) {
            return res.status(400).json({
                error: "Período inválido."
            });
        }

        const store = await validateStore(storeId, req.userId);

        if (!store) {
            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        const range = getDateRange(period, startDate, endDate);

        const startTimestamp = `${range.startDate} 00:00:00`;
        const endTimestamp = `${range.endDate} 23:59:59.999`;

        // Vendas aprovadas
        const salesResult = await pool.query(
            `SELECT
                id,
                product_name,
                price,
                created_at
             FROM orders
             WHERE store_id = $1
               AND status = 'approved'
               AND created_at >=
                   ($2::timestamp AT TIME ZONE 'America/Sao_Paulo')
               AND created_at <=
                   ($3::timestamp AT TIME ZONE 'America/Sao_Paulo')
             ORDER BY created_at DESC`,
            [storeId, startTimestamp, endTimestamp]
        );

        // Despesas
        const expensesResult = await pool.query(
            `SELECT
                id,
                description,
                amount,
                category,
                created_at
             FROM expenses
             WHERE store_id = $1
               AND created_at >=
                   ($2::timestamp AT TIME ZONE 'America/Sao_Paulo')
               AND created_at <=
                   ($3::timestamp AT TIME ZONE 'America/Sao_Paulo')
             ORDER BY created_at DESC`,
            [storeId, startTimestamp, endTimestamp]
        );

        const sales = salesResult.rows;
        const expenses = expensesResult.rows;

        const income = sales.reduce(
            (total, sale) => total + Number(sale.price),
            0
        );

        const totalExpenses = expenses.reduce(
            (total, expense) => total + Number(expense.amount),
            0
        );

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

        // Agrupar movimentações por dia
        const chartMap = new Map();

        for (const transaction of transactions) {
            const date = new Date(transaction.created_at)
                .toLocaleDateString("en-CA", {
                    timeZone: "America/Sao_Paulo"
                });

            if (!chartMap.has(date)) {
                chartMap.set(date, {
                    date,
                    income: 0,
                    expenses: 0
                });
            }

            const item = chartMap.get(date);

            if (transaction.type === "income") {
                item.income += transaction.amount;
            } else {
                item.expenses += transaction.amount;
            }
        }

        const chart = [...chartMap.values()]
            .sort((a, b) => a.date.localeCompare(b.date))
            .map(item => ({
                ...item,
                date: item.date.slice(5).split("-").reverse().join("/")
            }));

        res.json({
            store: {
                id: store.id,
                name: store.name
            },

            period: range,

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
            error: error.message || "Erro ao gerar relatório."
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

        if (!storeId || !description || description.trim().length < 2) {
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
