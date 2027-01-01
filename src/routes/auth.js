
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");

const router = express.Router();

// ======================================
// CONFIGURAÇÃO
// ======================================

const genericResetMessage =
    "Solicitação confirmada! Aguarde. Nossa equipe de suporte irá analisar seu pedido e entrar em contato pelo e-mail informado.";

// ======================================
// CADASTRO
// ======================================

router.post("/register", async (req, res) => {
    try {
        const { name, email, password } = req.body;

        if (!name || !email || !password) {
            return res.status(400).json({
                error: "Preencha todos os campos."
            });
        }

        if (typeof password !== "string" || password.length < 8) {
            return res.status(400).json({
                error: "A senha precisa ter pelo menos 8 caracteres."
            });
        }

        const normalizedEmail = email.trim().toLowerCase();

        const existingUser = await pool.query(
            "SELECT id FROM users WHERE email = $1",
            [normalizedEmail]
        );

        if (existingUser.rows.length > 0) {
            return res.status(409).json({
                error: "Este e-mail já está cadastrado."
            });
        }

        const passwordHash = await bcrypt.hash(password, 12);

        const result = await pool.query(
            `INSERT INTO users (name, email, password_hash)
             VALUES ($1, $2, $3)
             RETURNING id, name, email, created_at`,
            [name.trim(), normalizedEmail, passwordHash]
        );

        const user = result.rows[0];

        const token = jwt.sign(
            { userId: user.id },
            process.env.JWT_SECRET,
            { expiresIn: "2h" }
        );

        return res.status(201).json({
            message: "Conta criada com sucesso!",
            user,
            token
        });

    } catch (error) {
        console.error("Registration error:", error);

        return res.status(500).json({
            error: "Erro interno ao criar conta."
        });
    }
});

// ======================================
// LOGIN
// ======================================

router.post("/login", async (req, res) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({
                error: "Informe e-mail e senha."
            });
        }

        const normalizedEmail = email.trim().toLowerCase();

        const result = await pool.query(
            `SELECT id, name, email, password_hash
             FROM users
             WHERE email = $1`,
            [normalizedEmail]
        );

        if (result.rows.length === 0) {
            return res.status(401).json({
                error: "E-mail ou senha incorretos."
            });
        }

        const user = result.rows[0];

        const passwordMatches = await bcrypt.compare(
            password,
            user.password_hash
        );

        if (!passwordMatches) {
            return res.status(401).json({
                error: "E-mail ou senha incorretos."
            });
        }

        const token = jwt.sign(
            { userId: user.id },
            process.env.JWT_SECRET,
            { expiresIn: "2h" }
        );

        return res.json({
            message: "Login realizado com sucesso!",
            user: {
                id: user.id,
                name: user.name,
                email: user.email
            },
            token
        });

    } catch (error) {
        console.error("Login error:", error);

        return res.status(500).json({
            error: "Erro interno ao fazer login."
        });
    }
});

// ======================================
// SOLICITAR RECUPERAÇÃO DE SENHA
// ======================================

router.post("/forgot-password", async (req, res) => {
    try {
        const { email } = req.body;

        if (
            typeof email !== "string" ||
            !email.trim() ||
            email.length > 254
        ) {
            return res.status(400).json({
                error: "Informe um e-mail válido."
            });
        }

        const normalizedEmail = email.trim().toLowerCase();

        const emailIsValid =
            /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail);

        if (!emailIsValid) {
            return res.status(400).json({
                error: "Informe um e-mail válido."
            });
        }

        // Localiza a conta sem revelar ao visitante se ela existe.
        const userResult = await pool.query(
            `SELECT id
             FROM users
             WHERE email = $1`,
            [normalizedEmail]
        );

        const userId = userResult.rows[0]?.id || null;

        // Evita solicitações repetidas em curto intervalo.
        const recentRequest = await pool.query(
            `SELECT id
             FROM password_recovery_requests
             WHERE email = $1
             AND created_at > NOW() - INTERVAL '1 minute'
             LIMIT 1`,
            [normalizedEmail]
        );

        if (recentRequest.rows.length > 0) {
            return res.json({
                message: genericResetMessage
            });
        }

        // Registra a solicitação para análise do suporte.
        await pool.query(
            `INSERT INTO password_recovery_requests
             (user_id, email, status)
             VALUES ($1, $2, 'pending')`,
            [userId, normalizedEmail]
        );

        return res.json({
            message: genericResetMessage
        });

    } catch (error) {
        console.error("Password recovery request error:", error);

        return res.status(500).json({
            error: "Não foi possível registrar sua solicitação. Tente novamente."
        });
    }
});

// ======================================
// REDEFINIR SENHA
// ======================================

router.post("/reset-password", async (req, res) => {
    const client = await pool.connect();

    let transactionStarted = false;

    try {
        const { token, password } = req.body;

        if (
            typeof token !== "string" ||
            !/^[a-f0-9]{64}$/i.test(token)
        ) {
            return res.status(400).json({
                error: "Link de recuperação inválido."
            });
        }

        if (typeof password !== "string" || password.length < 8) {
            return res.status(400).json({
                error: "A senha precisa ter pelo menos 8 caracteres."
            });
        }

        const tokenHash = crypto
            .createHash("sha256")
            .update(token)
            .digest("hex");

        await client.query("BEGIN");
        transactionStarted = true;

        const tokenResult = await client.query(
            `SELECT id, user_id
             FROM password_reset_tokens
             WHERE token_hash = $1
             AND used_at IS NULL
             AND expires_at > NOW()
             FOR UPDATE`,
            [tokenHash]
        );

        if (tokenResult.rows.length === 0) {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return res.status(400).json({
                error: "Este link é inválido ou expirou. Solicite outro."
            });
        }

        const resetRecord = tokenResult.rows[0];

        const passwordHash = await bcrypt.hash(password, 12);

        const updateResult = await client.query(
            `UPDATE users
             SET password_hash = $1
             WHERE id = $2`,
            [passwordHash, resetRecord.user_id]
        );

        if (updateResult.rowCount === 0) {
            throw new Error("Usuário não encontrado.");
        }

        await client.query(
            `UPDATE password_reset_tokens
             SET used_at = NOW()
             WHERE user_id = $1
             AND used_at IS NULL`,
            [resetRecord.user_id]
        );

        await client.query("COMMIT");
        transactionStarted = false;

        return res.json({
            message: "Senha redefinida com sucesso! Você já pode fazer login."
        });

    } catch (error) {
        if (transactionStarted) {
            await client.query("ROLLBACK").catch(() => {});
        }

        console.error("Password reset error:", error);

        return res.status(500).json({
            error: "Erro ao redefinir a senha."
        });

    } finally {
        client.release();
    }
});

// ======================================
// USUÁRIO LOGADO
// ======================================

router.get("/me", authMiddleware, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT id, name, email, created_at
             FROM users
             WHERE id = $1`,
            [req.userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: "Usuário não encontrado."
            });
        }

        return res.status(200).json({
            user: result.rows[0]
        });

    } catch (error) {
        console.error("Erro ao buscar usuário:", error);

        return res.status(500).json({
            error: "Erro ao buscar usuário."
        });
    }
});

module.exports = router;
