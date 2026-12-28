
require("dotenv").config({
    path: require("path").resolve(__dirname, "../.env")
});

const {
    Client,
    GatewayIntentBits,
    REST,
    Routes,
    SlashCommandBuilder,
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    PermissionFlagsBits,
    ChannelType
} = require("discord.js");

const pool = require("./database/connection");

const client = new Client({
    intents: [GatewayIntentBits.Guilds]
});

// ==========================================
// CONFIGURAÇÕES
// ==========================================

function formatPrice(price) {
    return `R$ ${Number(price).toFixed(2).replace(".", ",")}`;
}

// ==========================================
// LOJA
// ==========================================

async function getStore(guildId) {
    const result = await pool.query(
        `SELECT id, name, slug
         FROM stores
         WHERE discord_guild_id = $1`,
        [guildId]
    );

    return result.rows[0];
}

// ==========================================
// PRODUTOS
// ==========================================

async function getProducts(guildId) {
    const result = await pool.query(
        `SELECT p.id, p.name, p.description, p.price,
                p.stock, p.active, p.download_url
         FROM products p
         JOIN stores s ON s.id = p.store_id
         WHERE s.discord_guild_id = $1
         ORDER BY p.created_at DESC
         LIMIT 25`,
        [guildId]
    );

    return result.rows;
}

function productMenu(products, action) {
    const options = products.map(product => ({
        label: product.name.substring(0, 100),
        description: `${formatPrice(product.price)} | Estoque: ${product.stock ?? 0}`.substring(0, 100),
        value: product.id
    }));

    const menu = new StringSelectMenuBuilder()
        .setCustomId(`select_${action}_product`)
        .setPlaceholder("Selecione um produto")
        .addOptions(options);

    return new ActionRowBuilder().addComponents(menu);
}


// ==========================================
// TICKETS E CONFIGURAÇÕES DA LOJA
// ==========================================

async function getBotSettings(storeId) {
    const result = await pool.query(
        `SELECT ticket_name, welcome_message,
                support_channel_id, log_channel_id, admin_role_id
         FROM bot_settings
         WHERE store_id = $1`,
        [storeId]
    );

    return result.rows[0] || {
        ticket_name: "compra",
        welcome_message: "Bem-vindo! Como podemos ajudar?",
        support_channel_id: null,
        log_channel_id: null,
        admin_role_id: null
    };
}

function sanitizeChannelName(name) {
    return String(name)
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
        .substring(0, 70) || "compra";
}

async function sendChannelNotification(guild, channelId, content) {
    if (!channelId) return;

    try {
        const channel = await guild.channels.fetch(channelId);

        if (channel && channel.type === ChannelType.GuildText) {
            await channel.send({
                content,
                allowedMentions: { parse: [] }
            });
        }
    } catch (error) {
        console.error("Erro ao enviar notificação:", error.message);
    }
}

async function createTicket(guild, user, product, store) {
    const settings = await getBotSettings(store.id);

    const ticketPrefix = sanitizeChannelName(settings.ticket_name);
    const ticketName = `${ticketPrefix}-${user.id}`;

    let channel = guild.channels.cache.find(channel =>
        channel.name === ticketName &&
        channel.type === ChannelType.GuildText
    );

    if (!channel) {
        const permissionOverwrites = [
            {
                id: guild.roles.everyone.id,
                deny: ["ViewChannel"]
            },
            {
                id: user.id,
                allow: [
                    "ViewChannel",
                    "SendMessages",
                    "ReadMessageHistory",
                    "AttachFiles",
                    "EmbedLinks"
                ]
            },
            {
                id: guild.ownerId,
                allow: [
                    "ViewChannel",
                    "SendMessages",
                    "ReadMessageHistory"
                ]
            },
            {
                id: client.user.id,
                allow: [
                    "ViewChannel",
                    "SendMessages",
                    "ReadMessageHistory",
                    "ManageChannels"
                ]
            }
        ];

        // Permissão do cargo de administrador configurado
        if (
            settings.admin_role_id &&
            guild.roles.cache.has(settings.admin_role_id)
        ) {
            permissionOverwrites.push({
                id: settings.admin_role_id,
                allow: [
                    "ViewChannel",
                    "SendMessages",
                    "ReadMessageHistory",
                    "ManageChannels"
                ]
            });
        }

        channel = await guild.channels.create({
            name: ticketName,
            type: ChannelType.GuildText,
            topic: `Pedido de ${user.username} | Loja: ${store.name}`,
            permissionOverwrites
        });
    }

    const embed = new EmbedBuilder()
        .setColor("#5865F2")
        .setTitle(`🛒 Pedido: ${product.name}`)
        .setDescription(
            `${settings.welcome_message}\n\n` +
            `Olá ${user}, seu ticket foi iniciado!\n\n` +
            "Confira os detalhes do seu pedido abaixo.\n\n" +
            "Utilize os botões abaixo para escolher a forma de pagamento."
        )
        .addFields(
            {
                name: "👤 Cliente",
                value: `${user.username}\n${user}`,
                inline: true
            },
            {
                name: "📦 Produto",
                value: product.name,
                inline: true
            },
            {
                name: "💰 Valor",
                value: formatPrice(product.price),
                inline: true
            },
            {
                name: "🏪 Loja",
                value: store.name,
                inline: false
            },
            {
                name: "📋 Status",
                value: "Aguardando pagamento",
                inline: false
            }
        )
        .setThumbnail(user.displayAvatarURL({ size: 256 }))
        .setFooter({
            text: `CatalogPro • ${store.name}`
        })
        .setTimestamp();

    const paymentRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId("copy_pix_code")
            .setLabel("Copiar Código Pix")
            .setEmoji("📋")
            .setStyle(ButtonStyle.Primary),

        new ButtonBuilder()
            .setCustomId("show_pix_qr")
            .setLabel("Ver QR Code")
            .setEmoji("📱")
            .setStyle(ButtonStyle.Success),

        new ButtonBuilder()
            .setCustomId("cancel_purchase")
            .setLabel("Cancelar Compra")
            .setEmoji("❌")
            .setStyle(ButtonStyle.Danger)
    );

    const adminMention = settings.admin_role_id &&
        guild.roles.cache.has(settings.admin_role_id)
        ? `<@&${settings.admin_role_id}> `
        : "";

    await channel.send({
        content: `${user} ${adminMention}`,
        embeds: [embed],
        components: [paymentRow],
        allowedMentions: {
            users: [user.id],
            roles: settings.admin_role_id ? [settings.admin_role_id] : []
        }
    });

    // Avisar o canal de suporte configurado
    await sendChannelNotification(
        guild,
        settings.support_channel_id,
        `🛒 Novo atendimento: ${channel}\nCliente: ${user.username}\nProduto: ${product.name}`
    );

    // Registrar no canal de logs configurado
    await sendChannelNotification(
        guild,
        settings.log_channel_id,
        `📋 Novo ticket criado: ${channel.name}\nLoja: ${store.name}\nCliente: ${user.username}\nProduto: ${product.name}`
    );

    return channel;
}

// ==========================================
// PAINEL DE PRODUTOS
// ==========================================

async function showProductManager(interaction) {
    const store = await getStore(interaction.guildId);

    if (!store) {
        return interaction.reply({
            content: "Nenhuma loja está vinculada a este servidor.",
            ephemeral: true
        });
    }

    const products = await getProducts(interaction.guildId);

    const description = products.length
        ? products.map((p, i) =>
            `**${i + 1}. ${p.name}**\n` +
            `💰 ${formatPrice(p.price)}  •  ` +
            `📦 Estoque: ${p.stock ?? 0}  •  ` +
            `${p.active ? "🟢 Ativo" : "🔴 Inativo"}`
        ).join("\n\n")
        : "Nenhum produto cadastrado ainda.";

    const embed = new EmbedBuilder()
        .setColor("#5865F2")
        .setAuthor({
            name: "CatalogPro • Gerenciamento"
        })
        .setTitle("📦 Gerenciar produtos")
        .setDescription(description)
        .addFields({
            name: "Total de produtos",
            value: `${products.length}/25`,
            inline: true
        })
        .setFooter({
            text: `${store.name} • Painel administrativo`
        })
        .setTimestamp();

    const actionRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId("edit_product_menu")
            .setLabel("Editar produto")
            .setEmoji("✏️")
            .setStyle(ButtonStyle.Primary)
            .setDisabled(products.length === 0),

        new ButtonBuilder()
            .setCustomId("delete_product_menu")
            .setLabel("Excluir produto")
            .setEmoji("🗑️")
            .setStyle(ButtonStyle.Danger)
            .setDisabled(products.length === 0)
    );

    const addRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId("add_product")
            .setLabel("Adicionar produto")
            .setEmoji("➕")
            .setStyle(ButtonStyle.Success)
    );

    return interaction.reply({
        embeds: [embed],
        components: [actionRow, addRow],
        ephemeral: true
    });
}

// ==========================================
// MODAL DE CADASTRO
// ==========================================

async function showAddProductModal(interaction) {
    const modal = new ModalBuilder()
        .setCustomId("add_product_modal")
        .setTitle("Adicionar produto");

    const name = new TextInputBuilder()
        .setCustomId("name")
        .setLabel("Nome do produto")
        .setStyle(TextInputStyle.Short)
        .setRequired(true);

    const description = new TextInputBuilder()
        .setCustomId("description")
        .setLabel("Descrição")
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false);

    const price = new TextInputBuilder()
        .setCustomId("price")
        .setLabel("Preço (ex: 5.90)")
        .setStyle(TextInputStyle.Short)
        .setRequired(true);

    const stock = new TextInputBuilder()
        .setCustomId("stock")
        .setLabel("Estoque")
        .setStyle(TextInputStyle.Short)
        .setRequired(true);

    const download = new TextInputBuilder()
        .setCustomId("download_url")
        .setLabel("Link de entrega")
        .setStyle(TextInputStyle.Short)
        .setRequired(false);

    modal.addComponents(
        new ActionRowBuilder().addComponents(name),
        new ActionRowBuilder().addComponents(description),
        new ActionRowBuilder().addComponents(price),
        new ActionRowBuilder().addComponents(stock),
        new ActionRowBuilder().addComponents(download)
    );

    await interaction.showModal(modal);
}

// ==========================================
// MODAL DE EDIÇÃO
// ==========================================

async function showEditProductModal(interaction, productId) {
    const result = await pool.query(
        `SELECT p.*
         FROM products p
         JOIN stores s ON s.id = p.store_id
         WHERE p.id = $1
         AND s.discord_guild_id = $2`,
        [productId, interaction.guildId]
    );

    const product = result.rows[0];

    if (!product) {
        return interaction.reply({
            content: "Produto não encontrado.",
            ephemeral: true
        });
    }

    const modal = new ModalBuilder()
        .setCustomId(`edit_product_modal_${product.id}`)
        .setTitle("Editar produto");

    const name = new TextInputBuilder()
        .setCustomId("name")
        .setLabel("Nome do produto")
        .setStyle(TextInputStyle.Short)
        .setValue(product.name)
        .setRequired(true);

    const description = new TextInputBuilder()
        .setCustomId("description")
        .setLabel("Descrição")
        .setStyle(TextInputStyle.Paragraph)
        .setValue(product.description || "")
        .setRequired(false);

    const price = new TextInputBuilder()
        .setCustomId("price")
        .setLabel("Preço")
        .setStyle(TextInputStyle.Short)
        .setValue(String(product.price))
        .setRequired(true);

    const stock = new TextInputBuilder()
        .setCustomId("stock")
        .setLabel("Estoque")
        .setStyle(TextInputStyle.Short)
        .setValue(String(product.stock ?? 0))
        .setRequired(true);

    const download = new TextInputBuilder()
        .setCustomId("download_url")
        .setLabel("Link de entrega")
        .setStyle(TextInputStyle.Short)
        .setValue(product.download_url || "")
        .setRequired(false);

    modal.addComponents(
        new ActionRowBuilder().addComponents(name),
        new ActionRowBuilder().addComponents(description),
        new ActionRowBuilder().addComponents(price),
        new ActionRowBuilder().addComponents(stock),
        new ActionRowBuilder().addComponents(download)
    );

    await interaction.showModal(modal);
}

// ==========================================
// INTERAÇÕES DO DISCORD
// ==========================================

client.on("interactionCreate", async interaction => {
    try {
        const isComponent =
            interaction.isButton() ||
            interaction.isStringSelectMenu() ||
            interaction.isModalSubmit();

        const isCustomerPurchase =
            interaction.isStringSelectMenu() &&
            interaction.customId === "buy_product_select";

        const isTicketAction =
            interaction.isButton() &&
            [
                "copy_pix_code",
                "show_pix_qr",
                "cancel_purchase"
            ].includes(interaction.customId);

        // Proteção das funções administrativas
        if (
            (interaction.isChatInputCommand() || isComponent) &&
            !isCustomerPurchase &&
            !isTicketAction &&
            !interaction.memberPermissions?.has(
                PermissionFlagsBits.ManageGuild
            )
        ) {
            return interaction.reply({
                content: "Você precisa ter permissão de Gerenciar Servidor para usar essa função.",
                ephemeral: true
            });
        }

        // ==================================
        // COMANDO /PAINEL
        // ==================================

        if (interaction.isChatInputCommand()) {
            if (interaction.commandName === "painel") {
                const store = await getStore(interaction.guildId);

                if (!store) {
                    return interaction.reply({
                        content: "Nenhuma loja está vinculada a este servidor.",
                        ephemeral: true
                    });
                }

                const embed = new EmbedBuilder()
                    .setColor("#5865F2")
                    .setAuthor({
                        name: "CatalogPro • Sistema de vendas"
                    })
                    .setTitle("🛍️ Painel da loja")
                    .setDescription(
                        `Bem-vindo ao painel de **${store.name}**!\n\n` +
                        "Gerencie seus produtos, acompanhe os pedidos e visualize seu catálogo."
                    )
                    .addFields(
                        {
                            name: "📦 Produtos",
                            value: "Adicione, edite ou exclua produtos.",
                            inline: true
                        },
                        {
                            name: "🛒 Pedidos",
                            value: "Acompanhe as compras realizadas.",
                            inline: true
                        },
                        {
                            name: "⚙️ Configurações",
                            value: "Gerencie as opções da sua loja.",
                            inline: true
                        }
                    )
                    .setFooter({
                        text: "CatalogPro • Painel administrativo"
                    })
                    .setTimestamp();

                const row1 = new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId("manage_products")
                        .setLabel("Produtos")
                        .setEmoji("📦")
                        .setStyle(ButtonStyle.Primary),

                    new ButtonBuilder()
                        .setCustomId("view_orders")
                        .setLabel("Pedidos")
                        .setEmoji("🛒")
                        .setStyle(ButtonStyle.Secondary)
                );

                const row2 = new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId("store_settings")
                        .setLabel("Configurações")
                        .setEmoji("⚙️")
                        .setStyle(ButtonStyle.Secondary),

                    new ButtonBuilder()
                        .setCustomId("view_catalog")
                        .setLabel("Ver catálogo")
                        .setEmoji("🛍️")
                        .setStyle(ButtonStyle.Success)
                );

                return interaction.reply({
                    embeds: [embed],
                    components: [row1, row2],
                    ephemeral: true
                });
            }
        }

        
        // ==================================
        // BOTÕES
        // ==================================

        if (interaction.isButton()) {

            // GERENCIAR PRODUTOS
            if (interaction.customId === "manage_products") {
                console.log("========== TESTE DE LOJA ==========");
                console.log("Servidor recebido:", interaction.guildId);

                const store = await getStore(interaction.guildId);
                console.log("Loja encontrada:", store);

                const products = await getProducts(interaction.guildId);

                console.log(
                    "Produtos encontrados:",
                    products.map(product => product.name)
                );

                console.log("===================================");

                return showProductManager(interaction);
            }

            // CATÁLOGO
            if (interaction.customId === "view_catalog") {
                await interaction.deferReply({
                    ephemeral: true
                });

                const store = await getStore(interaction.guildId);

                if (!store) {
                    return interaction.editReply("Loja não encontrada.");
                }

                const products = await getProducts(interaction.guildId);

                const availableProducts = products.filter(
                    product => product.active && product.stock > 0
                );

                if (!availableProducts.length) {
                    return interaction.editReply(
                        "Não existem produtos disponíveis para compra."
                    );
                }

                const menu = new StringSelectMenuBuilder()
                    .setCustomId("buy_product_select")
                    .setPlaceholder("Escolha um produto para comprar")
                    .addOptions(
                        availableProducts.map(product => ({
                            label: product.name.substring(0, 100),
                            description: formatPrice(product.price),
                            value: product.id
                        }))
                    );

                const row = new ActionRowBuilder().addComponents(menu);

                const embed = new EmbedBuilder()
                    .setColor("#57F287")
                    .setTitle(`🛍️ Catálogo • ${store.name}`)
                    .setDescription(
                        "Escolha abaixo o produto que deseja comprar.\n\n" +
                        "Após selecionar, um ticket privado será criado para você."
                    )
                    .setFooter({
                        text: "CatalogPro • Catálogo de produtos"
                    });

                return interaction.editReply({
                    embeds: [embed],
                    components: [row]
                });
            }

            // PEDIDOS
            if (interaction.customId === "view_orders") {
                await interaction.deferReply({
                    ephemeral: true
                });

                const store = await getStore(interaction.guildId);

                if (!store) {
                    return interaction.editReply(
                        "Nenhuma loja vinculada a este servidor."
                    );
                }

                const result = await pool.query(
                    `SELECT customer_username, product_name, price, status, created_at
                     FROM orders
                     WHERE store_id = $1
                     ORDER BY created_at DESC
                     LIMIT 10`,
                    [store.id]
                );

                if (!result.rows.length) {
                    return interaction.editReply(
                        "Ainda não existem pedidos nesta loja."
                    );
                }

                const description = result.rows.map((order, index) => {
                    const date = new Date(
                        order.created_at
                    ).toLocaleString("pt-BR");

                    return [
                        `**${index + 1}. ${order.product_name}**`,
                        `👤 Cliente: ${order.customer_username || "Não informado"}`,
                        `💰 Valor: ${formatPrice(order.price)}`,
                        `📋 Status: ${order.status}`,
                        `🕒 Data: ${date}`
                    ].join("\n");
                }).join("\n\n");

                const embed = new EmbedBuilder()
                    .setColor("#5865F2")
                    .setTitle("🛒 Pedidos da loja")
                    .setDescription(description)
                    .setFooter({
                        text: "CatalogPro • Últimos 10 pedidos"
                    })
                    .setTimestamp();

                return interaction.editReply({
                    embeds: [embed]
                });
            }

            // ADICIONAR PRODUTO
            if (interaction.customId === "add_product") {
                return showAddProductModal(interaction);
            }

            // MENU DE EDIÇÃO OU EXCLUSÃO
            if (
                interaction.customId === "edit_product_menu" ||
                interaction.customId === "delete_product_menu"
            ) {
                await interaction.deferReply({
                    ephemeral: true
                });

                const products = await getProducts(interaction.guildId);

                if (!products.length) {
                    return interaction.editReply(
                        "Nenhum produto cadastrado."
                    );
                }

                const action =
                    interaction.customId === "edit_product_menu"
                        ? "edit"
                        : "delete";

                return interaction.editReply({
                    content: action === "edit"
                        ? "✏️ Selecione o produto que deseja editar:"
                        : "🗑️ Selecione o produto que deseja excluir:",
                    components: [
                        productMenu(products, action)
                    ]
                });
            }

            // CONFIRMAR EXCLUSÃO
            if (interaction.customId.startsWith("confirm_delete_")) {
                const productId = interaction.customId.replace(
                    "confirm_delete_",
                    ""
                );

                const result = await pool.query(
                    `DELETE FROM products p
                     USING stores s
                     WHERE p.store_id = s.id
                     AND p.id = $1
                     AND s.discord_guild_id = $2
                     RETURNING p.name`,
                    [productId, interaction.guildId]
                );

                if (!result.rows.length) {
                    return interaction.update({
                        content: "Produto não encontrado.",
                        embeds: [],
                        components: []
                    });
                }

                return interaction.update({
                    content: `✅ Produto **${result.rows[0].name}** excluído com sucesso!`,
                    embeds: [],
                    components: []
                });
            }

            // CANCELAR EXCLUSÃO
            if (interaction.customId.startsWith("cancel_delete_")) {
                return interaction.update({
                    content: "Exclusão cancelada.",
                    embeds: [],
                    components: []
                });
            }

            // CONFIGURAÇÕES
            if (interaction.customId === "store_settings") {
                return interaction.reply({
                    content: "As configurações da loja ainda estão sendo desenvolvidas.",
                    ephemeral: true
                });
            }

            // BOTÃO COPIAR PIX
            if (interaction.customId === "copy_pix_code") {
                return interaction.reply({
                    content: "⚠️ A integração com Mercado Pago ainda não foi configurada. O código Pix estará disponível aqui quando ela estiver pronta.",
                    ephemeral: true
                });
            }

            // BOTÃO QR CODE
            if (interaction.customId === "show_pix_qr") {
                return interaction.reply({
                    content: "⚠️ O QR Code Pix estará disponível após a integração com Mercado Pago.",
                    ephemeral: true
                });
            }

            // CANCELAR COMPRA
            if (interaction.customId === "cancel_purchase") {
                const channel = interaction.channel;

                if (
                    !channel ||
                    channel.type !== ChannelType.GuildText ||
                    !channel.name.startsWith("pedido-")
                ) {
                    return interaction.reply({
                        content: "Este botão só pode ser usado dentro de um ticket de compra.",
                        ephemeral: true
                    });
                }

                await interaction.reply({
                    content: "❌ Compra cancelada. Este ticket será fechado.",
                    ephemeral: true
                });

                setTimeout(async () => {
                    await channel.delete("Compra cancelada pelo cliente").catch(console.error);
                }, 3000);

                return;
            }
        }


        // ==================================
        // MENUS DE SELEÇÃO
        // ==================================

        if (interaction.isStringSelectMenu()) {
            const productId = interaction.values[0];

            // COMPRA DE PRODUTO
            if (interaction.customId === "buy_product_select") {
                await interaction.deferReply({
                    ephemeral: true
                });

                const store = await getStore(interaction.guildId);

                if (!store) {
                    return interaction.editReply("Loja não encontrada.");
                }

                const result = await pool.query(
                    `SELECT id, name, price, stock, active
                     FROM products
                     WHERE id = $1
                     AND store_id = $2`,
                    [productId, store.id]
                );

                const product = result.rows[0];

                if (
                    !product ||
                    !product.active ||
                    product.stock <= 0
                ) {
                    return interaction.editReply(
                        "Este produto não está mais disponível."
                    );
                }

                const ticket = await createTicket(
                    interaction.guild,
                    interaction.user,
                    product,
                    store
                );

                return interaction.editReply({
                    content: `✅ Seu atendimento está pronto: ${ticket}`
                });
            }

            // SELECIONAR PRODUTO PARA EDITAR
            if (interaction.customId === "select_edit_product") {
                return showEditProductModal(
                    interaction,
                    productId
                );
            }

            // SELECIONAR PRODUTO PARA EXCLUIR
            if (interaction.customId === "select_delete_product") {
                const result = await pool.query(
                    `SELECT p.id, p.name
                     FROM products p
                     JOIN stores s ON s.id = p.store_id
                     WHERE p.id = $1
                     AND s.discord_guild_id = $2`,
                    [productId, interaction.guildId]
                );

                const product = result.rows[0];

                if (!product) {
                    return interaction.update({
                        content: "Produto não encontrado.",
                        components: []
                    });
                }

                const row = new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId(`confirm_delete_${product.id}`)
                        .setLabel("Confirmar exclusão")
                        .setStyle(ButtonStyle.Danger),

                    new ButtonBuilder()
                        .setCustomId(`cancel_delete_${product.id}`)
                        .setLabel("Cancelar")
                        .setStyle(ButtonStyle.Secondary)
                );

                return interaction.update({
                    content: `Tem certeza que deseja excluir **${product.name}**?`,
                    components: [row]
                });
            }
        }

        // ==================================
        // ENVIO DOS MODAIS
        // ==================================

        if (interaction.isModalSubmit()) {

            // CADASTRAR PRODUTO
            if (interaction.customId === "add_product_modal") {
                const name = interaction.fields.getTextInputValue("name");

                const description = interaction.fields.getTextInputValue(
                    "description"
                );

                const price = Number(
                    interaction.fields.getTextInputValue("price").replace(",", ".")
                );

                const stock = Number(
                    interaction.fields.getTextInputValue("stock")
                );

                const download = interaction.fields.getTextInputValue(
                    "download_url"
                );

                if (
                    !Number.isFinite(price) ||
                    price < 0 ||
                    !Number.isInteger(stock) ||
                    stock < 0
                ) {
                    return interaction.reply({
                        content: "Preço ou estoque inválido.",
                        ephemeral: true
                    });
                }

                const store = await getStore(interaction.guildId);

                if (!store) {
                    return interaction.reply({
                        content: "Loja não encontrada.",
                        ephemeral: true
                    });
                }

                await pool.query(
                    `INSERT INTO products
                     (store_id, name, description, price, stock, download_url)
                     VALUES ($1, $2, $3, $4, $5, $6)`,
                    [
                        store.id,
                        name,
                        description || null,
                        price,
                        stock,
                        download || null
                    ]
                );

                return interaction.reply({
                    content: `✅ Produto **${name}** cadastrado com sucesso!`,
                    ephemeral: true
                });
            }

            // EDITAR PRODUTO
            if (interaction.customId.startsWith("edit_product_modal_")) {
                const productId = interaction.customId.replace(
                    "edit_product_modal_",
                    ""
                );

                const name = interaction.fields.getTextInputValue("name");

                const description = interaction.fields.getTextInputValue(
                    "description"
                );

                const price = Number(
                    interaction.fields.getTextInputValue("price").replace(",", ".")
                );

                const stock = Number(
                    interaction.fields.getTextInputValue("stock")
                );

                const download = interaction.fields.getTextInputValue(
                    "download_url"
                );

                if (
                    !Number.isFinite(price) ||
                    price < 0 ||
                    !Number.isInteger(stock) ||
                    stock < 0
                ) {
                    return interaction.reply({
                        content: "Preço ou estoque inválido.",
                        ephemeral: true
                    });
                }

                const result = await pool.query(
                    `UPDATE products p
                     SET name = $1,
                         description = $2,
                         price = $3,
                         stock = $4,
                         download_url = $5
                     FROM stores s
                     WHERE p.store_id = s.id
                     AND p.id = $6
                     AND s.discord_guild_id = $7
                     RETURNING p.id`,
                    [
                        name,
                        description || null,
                        price,
                        stock,
                        download || null,
                        productId,
                        interaction.guildId
                    ]
                );

                if (!result.rows.length) {
                    return interaction.reply({
                        content: "Produto não encontrado.",
                        ephemeral: true
                    });
                }

                return interaction.reply({
                    content: `✅ Produto **${name}** atualizado com sucesso!`,
                    ephemeral: true
                });
            }
        }

    } catch (error) {
        console.error("Erro na interação:", error);

        const message = {
            content: "Ocorreu um erro ao executar esta ação. Verifique o console.",
            ephemeral: true
        };

        if (interaction.deferred || interaction.replied) {
            await interaction.followUp(message).catch(() => {});
        } else {
            await interaction.reply(message).catch(() => {});
        }
    }
});

// ==========================================
// DETECTAR ENTRADA E SAÍDA DE SERVIDORES
// ==========================================

client.on("guildCreate", async (guild) => {
    console.log(
        `CatalogPro adicionado ao servidor: ${guild.name} (${guild.id})`
    );
});

client.on("guildDelete", async (guild) => {
    console.log(
        `CatalogPro removido do servidor: ${guild.name} (${guild.id})`
    );
});

// ==========================================
// INICIAR BOT
// ==========================================

async function startBot() {
    const commands = [
        new SlashCommandBuilder()
            .setName("painel")
            .setDescription("Abre o painel do CatalogPro")
            .setDefaultMemberPermissions(
                PermissionFlagsBits.ManageGuild
            )
    ];

    const rest = new REST({
        version: "10"
    }).setToken(process.env.DISCORD_BOT_TOKEN);

    await rest.put(
        Routes.applicationCommands(process.env.DISCORD_CLIENT_ID),
        {
            body: commands.map(command => command.toJSON())
        }
    );

    await client.login(process.env.DISCORD_BOT_TOKEN);

    console.log(`CatalogPro conectado como ${client.user.tag}`);
}

startBot().catch(error => {
    console.error("Erro ao iniciar o CatalogPro:", error);
});
