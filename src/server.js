
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const cookieParser = require("cookie-parser");

const pool = require("./database/connection");
const authMiddleware = require("./middleware/authMiddleware");

const app = express();

app.use(cors());
app.use(cookieParser());

app.use(express.json({
    verify: (req, res, buffer) => {
        req.rawBody = Buffer.from(buffer);
    }
}));

app.use(express.urlencoded({ extended: true }));

// ARQUIVOS PÚBLICOS
const publicPath = path.join(__dirname, "../public");

console.log("Pasta pública:", publicPath);
console.log(
    "Login encontrado:",
    fs.existsSync(path.join(publicPath, "login.html"))
);

app.use(express.static(publicPath));

// IMPORTAÇÃO DAS ROTAS
const authRoutes = require("./routes/auth");
const storeRoutes = require("./routes/stores");
const productRoutes = require("./routes/products");
const profileRoutes = require("./routes/profile");
const orderRoutes = require("./routes/orders");
const subscriptionRoutes = require("./routes/subscriptions");
const adminRoutes = require("./routes/admin");
const discordRoutes = require("./routes/discord");
const paymentRoutes = require("./routes/payments");
const botSettingsRoutes = require("./routes/botSettings");
const reportRoutes = require("./routes/reports");
const activityRoutes = require("./routes/activity");

require("./bot");

// ROTAS DA API
app.use("/api/auth", authRoutes);
app.use("/api/stores", storeRoutes);
app.use("/api/products", productRoutes);
app.use("/api/profile", profileRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/subscriptions", subscriptionRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/discord", discordRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/bot-settings", botSettingsRoutes);
app.use("/api/reports", reportRoutes);
app.use("/api/activity", activityRoutes);

// ======================================
// ATIVIDADE / USUÁRIOS ONLINE
// ======================================

app.post("/api/activity/heartbeat", authMiddleware, async (req, res) => {
    try {
        await pool.query(
            `UPDATE users
             SET last_seen_at = NOW()
             WHERE id = $1`,
            [req.userId]
        );

        return res.json({
            success: true
        });

    } catch (error) {
        console.error("Erro ao atualizar atividade:", error.message);

        return res.status(500).json({
            error: "Não foi possível atualizar sua atividade."
        });
    }
});

// TESTE DO ENDPOINT DO WEBHOOK
app.get("/api/subscriptions/webhook", (req, res) => {
    res.status(200).json({
        message: "Webhook do CatalogPro encontrado!",
        status: "online"
    });
});

// TESTE DE PERFIL
app.get("/teste-perfil", (req, res) => {
    res.json({
        teste: "Servidor funcionando!"
    });
});

// PÁGINA INICIAL
app.get("/", (req, res) => {
    res.sendFile(path.join(publicPath, "index.html"));
});

// SAÚDE DO SERVIDOR
app.get("/health", async (req, res) => {
    try {
        await pool.query("SELECT NOW()");

        res.json({
            server: "online",
            database: "connected"
        });
    } catch (error) {
        console.error("ERRO POSTGRESQL:", error.message);

        res.status(500).json({
            server: "online",
            database: "disconnected"
        });
    }
});

// ROTA NÃO ENCONTRADA
app.use((req, res) => {
    console.log("Rota não encontrada:", req.method, req.originalUrl);

    res.status(404).json({
        error: "Rota não encontrada",
        path: req.originalUrl
    });
});

// TRATAMENTO DE ERROS
app.use((error, req, res, next) => {
    console.error("ERRO NO SERVIDOR:", error);

    res.status(500).json({
        error: "Erro interno do servidor"
    });
});

// INICIALIZAÇÃO
const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
    console.log("CatalogPro running on port " + PORT);
});
