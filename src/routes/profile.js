
const express = require("express");
const router = express.Router();
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const pool = require("../database/connection");
const authMiddleware = require("../middleware/authMiddleware");

const uploadDir = path.join(__dirname, "../../public/uploads/profiles");

fs.mkdirSync(uploadDir, { recursive: true });

// ======================================
// CONFIGURAÇÃO DO UPLOAD
// ======================================

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, uploadDir);
    },

    filename: (req, file, cb) => {
        const extension = path.extname(file.originalname).toLowerCase();
        cb(null, crypto.randomUUID() + extension);
    }
});

const upload = multer({
    storage,
    limits: {
        fileSize: 3 * 1024 * 1024
    },
    fileFilter: (req, file, cb) => {
        const allowed = ["image/jpeg", "image/png", "image/webp"];

        if (!allowed.includes(file.mimetype)) {
            return cb(new Error("Envie uma imagem JPG, PNG ou WEBP."));
        }

        cb(null, true);
    }
});

// ======================================
// CARREGAR PERFIL
// ======================================

router.get("/me", authMiddleware, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT name, email, profile_image
             FROM users
             WHERE id = $1`,
            [req.userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: "Usuário não encontrado."
            });
        }

        res.json({
            user: result.rows[0]
        });

    } catch (error) {
        console.error("Erro ao carregar perfil:", error);

        res.status(500).json({
            error: "Erro ao carregar perfil."
        });
    }
});

// ======================================
// ATUALIZAR NOME
// ======================================

router.put("/me", authMiddleware, async (req, res) => {
    try {
        const name = String(req.body.name || "").trim();

        if (!name) {
            return res.status(400).json({
                error: "Informe seu nome."
            });
        }

        if (name.length > 100) {
            return res.status(400).json({
                error: "O nome deve ter no máximo 100 caracteres."
            });
        }

        const result = await pool.query(
            `UPDATE users
             SET name = $1
             WHERE id = $2
             RETURNING name, email, profile_image`,
            [name, req.userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: "Usuário não encontrado."
            });
        }

        res.json({
            message: "Nome atualizado com sucesso!",
            user: result.rows[0]
        });

    } catch (error) {
        console.error("Erro ao atualizar nome:", error);

        res.status(500).json({
            error: "Erro ao atualizar nome."
        });
    }
});

// ======================================
// ENVIAR FOTO DE PERFIL
// ======================================

router.post(
    "/upload",
    authMiddleware,
    upload.single("profileImage"),
    async (req, res) => {

        let savedPath = null;

        try {
            if (!req.file) {
                return res.status(400).json({
                    error: "Selecione uma imagem."
                });
            }

            savedPath = req.file.path;

            const imageUrl = `/uploads/profiles/${req.file.filename}`;

            const result = await pool.query(
                `UPDATE users
                 SET profile_image = $1
                 WHERE id = $2
                 RETURNING profile_image`,
                [imageUrl, req.userId]
            );

            if (result.rows.length === 0) {
                fs.unlinkSync(savedPath);
                return res.status(404).json({
                    error: "Usuário não encontrado."
                });
            }

            res.json({
                message: "Foto de perfil atualizada!",
                profileImage: result.rows[0].profile_image
            });

        } catch (error) {
            if (savedPath && fs.existsSync(savedPath)) {
                fs.unlinkSync(savedPath);
            }

            console.error("Erro no upload:", error);

            res.status(500).json({
                error: "Não foi possível salvar a foto."
            });
        }
    }
);

// ======================================
// TRATAR ERROS DO MULTER
// ======================================

router.use((error, req, res, next) => {
    if (error instanceof multer.MulterError) {
        if (error.code === "LIMIT_FILE_SIZE") {
            return res.status(400).json({
                error: "A imagem deve ter no máximo 3 MB."
            });
        }
    }

    if (error) {
        return res.status(400).json({
            error: error.message || "Erro ao enviar imagem."
        });
    }

    next();
});

module.exports = router;
