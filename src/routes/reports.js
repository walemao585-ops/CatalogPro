const express = require("express");
const router = express.Router();

const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");

const TIMEZONE = "America/Sao_Paulo";

// Converte uma data para YYYY-MM-DD no horário de São Paulo.
function getSaoPauloDate() {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: TIMEZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(new Date());

    const values = {};

    for (const part of parts) {
        values[part.type] = part.value;
    }

    return `${values.year}-${values.month}-${values.day}`;
}

function addDays(dateString, amount) {
    const date = new Date(`${dateString}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + amount);
    return date.toISOString().slice(0, 10);
}

function isValidDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }

    const date = new Date(`${value}T00:00:00Z`);

    return !Number.isNaN(date.getTime()) &&
        date.toISOString().slice(0, 10) === value;
}

// Confere se a loja pertence ao usuário autenticado.
async function getUserStore(storeId, userId) {
    const result = await pool.query(
        `SELECT id
         FROM stores
         WHERE id = $1 AND user_id = $2`,
        [storeId, userId]
    );

    return result.rows[0] || null;
}

// ======================================
// RELATÓRIO FINANCEIRO
// GET /api/reports?storeId=UUID&period=today
// ======================================

router.get("/", authMiddleware, async (req, res) => {
    try {
        const { storeId, period = "today" } = req.query;

        if (!storeId) {
            return res.status(400).json({
                error: "Selecione uma loja."
            });
        }

        const store = await getUserStore(storeId, req.userId);

        if (!store) {
            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        const today = getSaoPauloDate();

        let startDate;
        let endDate = today;

        if (period === "today") {
            startDate = today;
        } else if (period === "7d") {
            startDate = addDays(today, -6);
        } else if (period === "30d") {
            startDate = addDays(today, -29);
        } else if (period === "custom") {
            startDate = req.query.startDate;
            endDate = req.query.endDate;

            if (
                !isValidDate(startDate || "") ||
                !isValidDate(endDate || "") ||
                startDate > endDate
            ) {
                return res.status(400).json({
                    error: "Informe um período personalizado válido."
                });
            }
        } else {
            return res.status(400).json({
                error: "Período inválido."
            });
        }

        const params = [storeId, startDate, endDate];

        // Datas dos registros convertidas de UTC para São Paulo.
        const orderDate = `
            ((created_at AT TIME ZONE 'UTC')
            AT TIME ZONE 'America/Sao_Paulo')::date
        `;

        const expenseDate = `
            ((created_at AT TIME ZONE 'UTC')
            AT TIME ZONE 'America/Sao_Paulo')::date
        `;

        // Indicadores financeiros.
        const totalsResult = await pool.query(
            `
            SELECT
                COALESCE((
                    SELECT SUM(price)
                    FROM orders
                    WHERE store_id = $1
                      AND LOWER(status) = 'approved'
                      AND ${orderDate} BETWEEN $2::date AND $3::date
                ), 0) AS income,

                (
                    SELECT COUNT(*)
                    FROM orders
                    WHERE store_id = $1
                      AND LOWER(status) = 'approved'
                      AND ${orderDate} BETWEEN $2::date AND $3::date
                ) AS sales_count,

                COALESCE((
                    SELECT SUM(amount)
                    FROM expenses
                    WHERE store_id = $1
                      AND ${expenseDate} BETWEEN $2::date AND $3::date
                ), 0) AS expenses,

                (
                    SELECT COUNT(*)
                    FROM expenses
                    WHERE store_id = $1
                      AND ${expenseDate} BETWEEN $2::date AND $3::date
                ) AS expenses_count
            `,
            params
        );

        const totals = totalsResult.rows[0];

        const income = Number(totals.income);
        const expenses = Number(totals.expenses);

        // Dados para o gráfico.
        const chartResult = await pool.query(
            `
            WITH days AS (
                SELECT generate_series(
                    $2::date,
                    $3::date,
                    INTERVAL '1 day'
                )::date AS day
            ),
            movements AS (
                SELECT
                    ${orderDate} AS day,
                    SUM(price) AS income,
                    0::numeric AS expenses
                FROM orders
                WHERE store_id = $1
                  AND LOWER(status) = 'approved'
                  AND ${orderDate} BETWEEN $2::date AND $3::date
                GROUP BY ${orderDate}

                UNION ALL

                SELECT
                    ${expenseDate} AS day,
                    0::numeric AS income,
                    SUM(amount) AS expenses
                FROM expenses
                WHERE store_id = $1
                  AND ${expenseDate} BETWEEN $2::date AND $3::date
                GROUP BY ${expenseDate}
            )
            SELECT
                TO_CHAR(days.day, 'DD/MM') AS date,
                COALESCE(SUM(movements.income), 0) AS income,
                COALESCE(SUM(movements.expenses), 0) AS expenses
            FROM days
            LEFT JOIN movements ON movements.day = days.day
            GROUP BY days.day
            ORDER BY days.day
            `,
            params
        );

        // Histórico de entradas e saídas.
        const transactionsResult = await pool.query(
            `
            SELECT *
            FROM (
                SELECT
                    id::text AS id,
                    product_name AS description,
                    price AS amount,
                    'income' AS type,
                    'Venda' AS category,
                    created_at
                FROM orders
                WHERE store_id = $1
                  AND LOWER(status) = 'approved'
                  AND ${orderDate} BETWEEN $2::date AND $3::date

                UNION ALL

                SELECT
                    id::text AS id,
                    description,
                    amount,
                    'expense' AS type,
                    category,
                    created_at
                FROM expenses
                WHERE store_id = $1
                  AND ${expenseDate} BETWEEN $2::date AND $3::date
            ) AS transactions
            ORDER BY created_at DESC
            LIMIT 100
            `,
            params
        );

        return res.json({
            period: {
                startDate,
                endDate
            },
            summary: {
                income,
                expenses,
                balance: income - expenses,
                salesCount: Number(totals.sales_count),
                expensesCount: Number(totals.expenses_count)
            },
            chart: chartResult.rows.map(item => ({
                date: item.date,
                income: Number(item.income),
                expenses: Number(item.expenses)
            })),
            transactions: transactionsResult.rows.map(item => ({
                ...item,
                amount: Number(item.amount)
            }))
        });

    } catch (error) {
        console.error("Erro ao gerar relatório:", error);

        return res.status(500).json({
            error: "Erro ao gerar relatório financeiro."
        });
    }
});

// ======================================
// REGISTRAR DESPESA
// POST /api/reports/expenses
// ======================================

router.post("/expenses", authMiddleware, async (req, res) => {
    try {
        const {
            storeId,
            description,
            amount,
            category = "Geral"
        } = req.body;

        if (!storeId) {
            return res.status(400).json({
                error: "Selecione uma loja."
            });
        }

        if (
            typeof description !== "string" ||
            description.trim().length < 2
        ) {
            return res.status(400).json({
                error: "Informe uma descrição válida."
            });
        }

        const numericAmount = Number(amount);

        if (
            !Number.isFinite(numericAmount) ||
            numericAmount <= 0
        ) {
            return res.status(400).json({
                error: "Informe um valor válido para a despesa."
            });
        }

        if (
            typeof category !== "string" ||
            category.trim().length === 0 ||
            category.trim().length > 100
        ) {
            return res.status(400).json({
                error: "Categoria inválida."
            });
        }

        const store = await getUserStore(storeId, req.userId);

        if (!store) {
            return res.status(404).json({
                error: "Loja não encontrada."
            });
        }

        const result = await pool.query(
            `
            INSERT INTO expenses (
                store_id,
                description,
                amount,
                category
            )
            VALUES ($1, $2, $3, $4)
            RETURNING id, store_id, description, amount, category, created_at
            `,
            [
                storeId,
                description.trim(),
                numericAmount,
                category.trim()
            ]
        );

        return res.status(201).json({
            message: "Despesa registrada com sucesso!",
            expense: result.rows[0]
        });

    } catch (error) {
        console.error("Erro ao registrar despesa:", error);

        return res.status(500).json({
            error: "Erro ao registrar despesa."
        });
    }
});

module.exports = router;