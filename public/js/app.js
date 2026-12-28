// ======================================
// DISCORD - CONECTAR
// ======================================

document.getElementById("connectDiscordBtn")?.addEventListener("click", () => {
    const status = document.getElementById("discordConnectionStatus");

    const inviteUrl =
        "https://discord.com/oauth2/authorize?client_id=1585148973180788859&permissions=116752&integration_type=0&scope=bot+applications.commands";

    if (!selectedBotStoreId) {
        if (status) {
            status.textContent = "Selecione uma loja primeiro.";
        }
        return;
    }

    window.open(inviteUrl, "_blank", "noopener,noreferrer");

    if (status) {
        status.textContent = "Convite do CatalogPro aberto. Adicione o bot ao seu servidor!";
        status.style.color = "#43d69b";
    }
});
