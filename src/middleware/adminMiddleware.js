const pool = require("../database/connection");

async function adminMiddleware(req, res, next) {
    try {
        const result = await pool.query(
            "SELECT email FROM users WHERE id = $1",
            [req.userId]
        );

        if (result.rows.length === 0) {
            return res.status(401).json({
                error: "Usuário não encontrado."
            });
        }

        const adminEmail = (
            process.env.ADMIN_EMAIL || ""
        ).trim().toLowerCase();

        const userEmail = result.rows[0].email
            .trim()
            .toLowerCase();

        if (!adminEmail || userEmail !== adminEmail) {
            return res.status(403).json({
                error: "Acesso restrito ao administrador."
            });
        }

        next();

    } catch (error) {
        console.error("Erro na proteção administrativa:", error);

        return res.status(500).json({
            error: "Erro ao verificar acesso administrativo."
        });
    }
}

module.exports = adminMiddleware;