
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const pool = require("./database/connection");

const app = express();

// Configurações
app.use(cors());

// Preserva o corpo original para validar a assinatura do webhook
app.use(express.json({
    verify: (req, res, buffer) => {
        req.rawBody = Buffer.from(buffer);
    }
}));

app.use(express.static("public"));

// Rotas
const authRoutes = require("./routes/auth");
const storeRoutes = require("./routes/stores");
const productRoutes = require("./routes/products");
const profileRoutes = require("./routes/profile");
const orderRoutes = require("./routes/orders");
const subscriptionRoutes = require("./routes/subscriptions");

app.use("/api/auth", authRoutes);

app.get("/teste-perfil", (req, res) => {
    res.json({ teste: "Servidor funcionando!" });
});

app.use("/api/stores", storeRoutes);
app.use("/api/products", productRoutes);
app.use("/api/profile", profileRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/subscriptions", subscriptionRoutes);

// Página inicial
app.get("/", (req, res) => {
    res.json({
        name: "CatalogPro",
        status: "online",
        version: "1.0.0"
    });
});

// Verificação do banco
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
            database: "disconnected",
            error: error.message
        });
    }
});

// Inicialização
const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
    console.log(`CatalogPro running on port ${PORT}`);
});
