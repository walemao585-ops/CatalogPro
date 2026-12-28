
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
    ChannelSelectMenuBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    PermissionFlagsBits,
    ChannelType,
    AttachmentBuilder
} = require("discord.js");

const pool = require("./database/connection");

const {
    gerarPix,
    verificarStatusPix
} = require("./services/mercadopago");

const client = new Client({
    intents: [GatewayIntentBits.Guilds]
});

// ==========================================
// CONFIGURAÇÕES
// ==========================================

function formatPrice(price) {
    return `R$ ${Number(price).toFixed(2).replace(".", ",")}`;
}

function isAdmin(interaction) {
    return interaction.memberPermissions?.has(
        PermissionFlagsBits.ManageGuild
    );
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
        label: String(product.name).substring(0, 100),
        description: `${formatPrice(product.price)} | Estoque: ${product.stock ?? 0}`.substring(0, 100),
        value: String(product.id)
    }));

    const menu = new StringSelectMenuBuilder()
        .setCustomId(`select_${action}_product`)
        .setPlaceholder("Selecione um produto")
        .addOptions(options);

    return new ActionRowBuilder().addComponents(menu);
}

// ==========================================
// CONFIGURAÇÕES DA LOJA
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

// ==========================================
// CRIAR TICKET E GERAR PIX
// ==========================================

async function createTicket(guild, user, product, store) {
    const settings = await getBotSettings(store.id);

    const ticketPrefix = sanitizeChannelName(settings.ticket_name);
    const ticketName = `${ticketPrefix}-${user.id}`;

    let channel = guild.channels.cache.find(ch =>
        ch.name === ticketName &&
        ch.type === ChannelType.GuildText
    );

    if (channel) {
        const activeOrder = await pool.query(
            `SELECT id
             FROM orders
             WHERE store_id = $1
             AND discord_channel_id = $2
             AND status = 'pending'
             LIMIT 1`,
            [store.id, channel.id]
        );

        if (activeOrder.rowCount > 0) {
            return channel;
        }
    }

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

    const orderResult = await pool.query(
        `INSERT INTO orders (
            store_id,
            product_id,
            customer_discord_id,
            customer_username,
            product_name,
            price,
            status,
            discord_channel_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7)
        RETURNING *`,
        [
            store.id,
            product.id,
            user.id,
            user.username,
            product.name,
            product.price,
            channel.id
        ]
    );

    const order = orderResult.rows[0];

    let pix;

    try {
        pix = await gerarPix(
            store.id,
            product.name,
            product.price,
            order.id
        );

        await pool.query(
            `UPDATE orders
             SET mp_payment_id = $1,
                 pix_qr_code = $2,
                 pix_qr_code_base64 = $3,
                 pix_ticket_url = $4
             WHERE id = $5`,
            [
                String(pix.id),
                pix.copiaECola,
                pix.qrCodeBase64,
                pix.ticketUrl,
                order.id
            ]
        );

    } catch (error) {
        console.error(
            "Erro ao gerar Pix:",
            error.response?.data || error.message
        );

        await pool.query(
            `UPDATE orders
             SET status = 'payment_error'
             WHERE id = $1`,
            [order.id]
        );

        await channel.send(
            "❌ Não foi possível gerar o Pix. Verifique se o Mercado Pago está conectado na aba Bot."
        );

        return channel;
    }

    const embed = new EmbedBuilder()
        .setColor("#7C3AED")
        .setAuthor({
            name: "CATALOGPRO • PAGAMENTO SEGURO",
            iconURL: client.user.displayAvatarURL()
        })
        .setTitle("⚡ PAGAMENTO VIA PIX")
        .setDescription(
            `${settings.welcome_message}\n\n` +
            `Olá ${user}! Seu pagamento foi gerado com sucesso.\n\n` +
            "Realize o pagamento seguindo as instruções abaixo."
        )
        .addFields(
            {
                name: "🛒 PRODUTO",
                value: `**${product.name}**`,
                inline: true
            },
            {
                name: "💰 VALOR",
                value: `**${formatPrice(product.price)}**`,
                inline: true
            },
            {
                name: "📌 INSTRUÇÕES DE PAGAMENTO",
                value:
                    "1️⃣ Copie o código Pix abaixo.\n" +
                    "2️⃣ Abra o aplicativo do seu banco.\n" +
                    "3️⃣ Escolha Pix Copia e Cola e realize o pagamento.\n" +
                    "4️⃣ Após pagar, clique em **Verificar Pagamento**.",
                inline: false
            },
            {
                name: "📋 STATUS DO PEDIDO",
                value: "🟡 Aguardando pagamento",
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
            .setLabel("Copiar código Pix")
            .setEmoji("📋")
            .setStyle(ButtonStyle.Primary),

        new ButtonBuilder()
            .setCustomId("show_pix_qr")
            .setLabel("Ver QR Code")
            .setEmoji("📱")
            .setStyle(ButtonStyle.Success),

        new ButtonBuilder()
            .setCustomId("verify_pix_payment")
            .setLabel("Verificar pagamento")
            .setEmoji("⚡")
            .setStyle(ButtonStyle.Secondary),

        new ButtonBuilder()
            .setCustomId("cancel_purchase")
            .setLabel("Cancelar")
            .setEmoji("✖️")
            .setStyle(ButtonStyle.Danger)
    );

    await channel.send({
        content: `${user}`,
        embeds: [embed],
        components: [paymentRow],
        allowedMentions: {
            users: [user.id]
        }
    });

    await sendChannelNotification(
        guild,
        settings.support_channel_id,
        `🛒 Novo pedido: ${channel}\nCliente: ${user.username}\nProduto: ${product.name}`
    );

    await sendChannelNotification(
        guild,
        settings.log_channel_id,
        `📋 Novo pedido: ${channel.name}\nLoja: ${store.name}\nCliente: ${user.username}\nProduto: ${product.name}`
    );

    return channel;
}

// ==========================================
// GERENCIAR PRODUTOS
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
            `💰 ${formatPrice(p.price)} • ` +
            `📦 Estoque: ${p.stock ?? 0} • ` +
            `${p.active ? "🟢 Ativo" : "🔴 Inativo"}`
        ).join("\n\n")
        : "Nenhum produto cadastrado ainda.";

    const embed = new EmbedBuilder()
        .setColor("#5865F2")
        .setAuthor({ name: "CatalogPro • Gerenciamento" })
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
// CRIAR CATÁLOGO
// ==========================================

async function showCatalogChannelSelector(interaction) {
    const store = await getStore(interaction.guildId);

    if (!store) {
        return interaction.reply({
            content: "Nenhuma loja está vinculada a este servidor.",
            ephemeral: true
        });
    }

    const products = await getProducts(interaction.guildId);

    if (!products.length) {
        return interaction.reply({
            content: "Você ainda não cadastrou produtos nesta loja.",
            ephemeral: true
        });
    }

    const channelMenu = new ChannelSelectMenuBuilder()
        .setCustomId("select_catalog_channel")
        .setPlaceholder("Escolha onde publicar o catálogo")
        .setChannelTypes(ChannelType.GuildText)
        .setMinValues(1)
        .setMaxValues(1);

    return interaction.reply({
        content:
            "🛍️ **CRIAR CATÁLOGO**\n\n" +
            `Loja: **${store.name}**\n\n` +
            "Escolha o canal onde seus clientes poderão visualizar e comprar seus produtos.",
        components: [
            new ActionRowBuilder().addComponents(channelMenu)
        ],
        ephemeral: true
    });
}

async function publishCatalog(interaction) {
    await interaction.deferReply({
        ephemeral: true
    });

    const store = await getStore(interaction.guildId);

    if (!store) {
        return interaction.editReply("Nenhuma loja vinculada a este servidor.");
    }

    const channelId = interaction.values[0];
    const channel = await interaction.guild.channels.fetch(channelId);

    if (!channel || channel.type !== ChannelType.GuildText) {
        return interaction.editReply("Canal inválido.");
    }

    const permissions = channel.permissionsFor(client.user);

    if (
        !permissions ||
        !permissions.has([
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks
        ])
    ) {
        return interaction.editReply(
            "❌ O bot não tem permissão para publicar nesse canal."
        );
    }

    const products = await getProducts(interaction.guildId);

    if (!products.length) {
        return interaction.editReply(
            "Você ainda não cadastrou produtos nesta loja."
        );
    }

    const availableProducts = products.filter(product =>
        product.active && Number(product.stock) > 0
    );

    const productDescription = products.map((product, index) => {
        const stock = Number(product.stock) || 0;

        const status = !product.active
            ? "⚫ Inativo"
            : stock > 0
                ? "🟢 Disponível"
                : "🟠 Esgotado";

        const description = product.description
            ? `\n${String(product.description).slice(0, 100)}`
            : "";

        return (
            `**${index + 1}. ${product.name}**\n` +
            `💰 ${formatPrice(product.price)}\n` +
            `📦 Estoque: ${stock}\n` +
            `${status}${description}`
        );
    }).join("\n\n");

    const safeDescription = productDescription.length > 3800
        ? productDescription.substring(0, 3750) +
          "\n\n*Catálogo resumido devido ao limite do Discord.*"
        : productDescription;

    const embed = new EmbedBuilder()
        .setColor("#7C3AED")
        .setAuthor({
            name: "CATALOGPRO • LOJA OFICIAL",
            iconURL: client.user.displayAvatarURL()
        })
        .setTitle(`🛍️ ${store.name}`)
        .setDescription(
            safeDescription +
            "\n\n━━━━━━━━━━━━━━━━━━━━\n" +
            "**🛒 COMO COMPRAR**\n" +
            "Selecione um produto no menu abaixo para iniciar seu pedido."
        )
        .addFields({
            name: "📊 RESUMO",
            value:
                `Produtos cadastrados: **${products.length}**\n` +
                `Disponíveis para compra: **${availableProducts.length}**`
        })
        .setFooter({
            text: "CatalogPro • Catálogo de produtos"
        })
        .setTimestamp();

    const components = [];

    if (availableProducts.length > 0) {
        const menu = new StringSelectMenuBuilder()
            .setCustomId("buy_product_select")
            .setPlaceholder("🛒 Escolha um produto para comprar")
            .addOptions(
                availableProducts.map(product => ({
                    label: String(product.name).substring(0, 100),
                    description:
                        `${formatPrice(product.price)} | Estoque: ${product.stock}`
                            .substring(0, 100),
                    value: String(product.id)
                }))
            );

        components.push(
            new ActionRowBuilder().addComponents(menu)
        );
    }

    await channel.send({
        embeds: [embed],
        components,
        allowedMentions: {
            parse: []
        }
    });

    return interaction.editReply(
        `✅ **Catálogo publicado com sucesso!**\n\n` +
        `🏪 Loja: ${store.name}\n` +
        `📍 Canal: ${channel}\n` +
        `📦 Produtos cadastrados: ${products.length}\n` +
        `🟢 Disponíveis: ${availableProducts.length}`
    );
}

// ==========================================
// INTERAÇÕES DO DISCORD
// ==========================================

client.on("interactionCreate", async interaction => {
    try {
        const isCustomerPurchase =
            interaction.isStringSelectMenu() &&
            interaction.customId === "buy_product_select";

        const ticketButtons = [
            "copy_pix_code",
            "show_pix_qr",
            "verify_pix_payment",
            "cancel_purchase"
        ];

        const isTicketAction =
            interaction.isButton() &&
            ticketButtons.includes(interaction.customId);

        const isCatalogChannelSelection =
            interaction.isChannelSelectMenu() &&
            interaction.customId === "select_catalog_channel";

        const isComponent =
            interaction.isButton() ||
            interaction.isStringSelectMenu() ||
            interaction.isChannelSelectMenu() ||
            interaction.isModalSubmit();

        // Proteção administrativa
        if (
            (interaction.isChatInputCommand() || isComponent) &&
            !isCustomerPurchase &&
            !isTicketAction &&
            !isCatalogChannelSelection &&
            !isAdmin(interaction)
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
                        "Gerencie seus produtos, acompanhe os pedidos e crie seu catálogo."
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
                        .setCustomId("create_catalog")
                        .setLabel("Criar catálogo")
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
        // SELEÇÃO DO CANAL DO CATÁLOGO
        // ==================================

        if (isCatalogChannelSelection) {
            return publishCatalog(interaction);
        }

        // ==================================
        // BOTÕES
        // ==================================

        if (interaction.isButton()) {

            if (interaction.customId === "manage_products") {
                return showProductManager(interaction);
            }

            if (interaction.customId === "create_catalog") {
                return showCatalogChannelSelector(interaction);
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

            // ==================================
            // AÇÕES DO PIX
            // ==================================

            if ([
                "copy_pix_code",
                "show_pix_qr",
                "verify_pix_payment"
            ].includes(interaction.customId)) {

                await interaction.deferReply({
                    ephemeral: true
                });

                const store = await getStore(interaction.guildId);

                if (!store) {
                    return interaction.editReply("Loja não encontrada.");
                }

                const result = await pool.query(
                    `SELECT o.*, p.download_url
                     FROM orders o
                     LEFT JOIN products p ON p.id = o.product_id
                     WHERE o.discord_channel_id = $1
                     AND o.store_id = $2
                     ORDER BY o.created_at DESC
                     LIMIT 1`,
                    [interaction.channelId, store.id]
                );

                const order = result.rows[0];

                if (!order) {
                    return interaction.editReply("Pedido não encontrado.");
                }

                if (
                    interaction.user.id !== order.customer_discord_id &&
                    !isAdmin(interaction)
                ) {
                    return interaction.editReply(
                        "Você não tem permissão para acessar este pedido."
                    );
                }

                // COPIAR PIX
                if (interaction.customId === "copy_pix_code") {
                    if (!order.pix_qr_code) {
                        return interaction.editReply(
                            "Código Pix indisponível."
                        );
                    }

                    return interaction.editReply({
                        content:
                            "📋 **PIX COPIA E COLA**\n\n" +
                            "Copie o código abaixo e cole no aplicativo do seu banco:\n\n" +
                            `\`\`\`\n${order.pix_qr_code}\n\`\`\``
                    });
                }

                // QR CODE
                if (interaction.customId === "show_pix_qr") {
                    if (!order.pix_qr_code_base64) {
                        return interaction.editReply(
                            "❌ QR Code indisponível. Utilize o Pix copia e cola."
                        );
                    }

                    const imageBuffer = Buffer.from(
                        order.pix_qr_code_base64,
                        "base64"
                    );

                    const attachment = new AttachmentBuilder(
                        imageBuffer,
                        { name: "catalogpro-pix.png" }
                    );

                    const qrEmbed = new EmbedBuilder()
                        .setColor("#7C3AED")
                        .setAuthor({
                            name: "CATALOGPRO • PAGAMENTO"
                        })
                        .setTitle("📱 PAGAMENTO VIA QR CODE")
                        .setDescription(
                            `🛒 **Produto:** ${order.product_name}\n` +
                            `💰 **Valor:** ${formatPrice(order.price)}\n\n` +
                            "Abra o aplicativo do seu banco e aponte a câmera para o QR Code abaixo.\n\n" +
                            "Após realizar o pagamento, clique em **Verificar Pagamento**."
                        )
                        .setImage("attachment://catalogpro-pix.png")
                        .setFooter({
                            text: `CatalogPro • ${store.name}`
                        })
                        .setTimestamp();

                    return interaction.editReply({
                        content: "",
                        embeds: [qrEmbed],
                        files: [attachment]
                    });
                }

                // VERIFICAR PAGAMENTO
                if (interaction.customId === "verify_pix_payment") {
                    if (order.status === "approved") {
                        return interaction.editReply(
                            "✅ Este pedido já foi confirmado."
                        );
                    }

                    if (order.status !== "pending") {
                        return interaction.editReply(
                            "Este pedido não está mais aguardando pagamento."
                        );
                    }

                    if (!order.mp_payment_id) {
                        return interaction.editReply(
                            "Não existe pagamento gerado para este pedido."
                        );
                    }

                    const paymentStatus = await verificarStatusPix(
                        store.id,
                        order.mp_payment_id
                    );

                    if (paymentStatus !== "approved") {
                        return interaction.editReply(
                            `⏳ Pagamento ainda não aprovado.\nStatus atual: **${paymentStatus}**`
                        );
                    }

                    const updated = await pool.query(
                        `UPDATE orders
                         SET status = 'approved'
                         WHERE id = $1
                         AND status = 'pending'
                         RETURNING id`,
                        [order.id]
                    );

                    if (!updated.rowCount) {
                        return interaction.editReply(
                            "Este pedido já foi processado."
                        );
                    }

                    await pool.query(
                        `UPDATE products
                         SET stock = GREATEST(stock - 1, 0)
                         WHERE id = $1`,
                        [order.product_id]
                    );

                    if (order.download_url) {
                        await interaction.channel.send({
                            content:
                                `✅ **PAGAMENTO CONFIRMADO!**\n\n` +
                                `📦 **Produto:** ${order.product_name}\n` +
                                `🔗 **Link de acesso:**\n${order.download_url}`,
                            allowedMentions: {
                                parse: []
                            }
                        });
                    } else {
                        await interaction.channel.send(
                            "✅ **Pagamento confirmado!** Entre em contato com o suporte para receber seu produto."
                        );
                    }

                    return interaction.editReply(
                        "✅ Pagamento aprovado pelo Mercado Pago! Seu produto foi liberado no ticket."
                    );
                }
            }

            // CANCELAR COMPRA
            if (interaction.customId === "cancel_purchase") {
                await interaction.deferReply({
                    ephemeral: true
                });

                const store = await getStore(interaction.guildId);

                if (!store) {
                    return interaction.editReply("Loja não encontrada.");
                }

                const result = await pool.query(
                    `SELECT id, customer_discord_id, status
                     FROM orders
                     WHERE discord_channel_id = $1
                     AND store_id = $2
                     ORDER BY created_at DESC
                     LIMIT 1`,
                    [interaction.channelId, store.id]
                );

                const order = result.rows[0];

                if (!order) {
                    return interaction.editReply("Pedido não encontrado.");
                }

                if (
                    interaction.user.id !== order.customer_discord_id &&
                    !isAdmin(interaction)
                ) {
                    return interaction.editReply(
                        "Você não tem permissão para cancelar este pedido."
                    );
                }

                if (order.status === "approved") {
                    return interaction.editReply(
                        "Este pedido já foi pago e não pode ser cancelado por aqui."
                    );
                }

                await pool.query(
                    `UPDATE orders
                     SET status = 'cancelled'
                     WHERE id = $1
                     AND status = 'pending'`,
                    [order.id]
                );

                await interaction.editReply(
                    "❌ Compra cancelada. O ticket será fechado."
                );

                setTimeout(async () => {
                    await interaction.channel.delete(
                        "Compra cancelada"
                    ).catch(console.error);
                }, 3000);

                return;
            }
        }

        // ==========================================
        // MENUS DE SELEÇÃO DE PRODUTOS
        // ==========================================

        if (interaction.isStringSelectMenu()) {
            const productId = interaction.values[0];

            // COMPRA
            if (interaction.customId === "buy_product_select") {
                await interaction.deferReply({
                    ephemeral: true
                });

                const store = await getStore(interaction.guildId);

                if (!store) {
                    return interaction.editReply("Loja não encontrada.");
                }

                const result = await pool.query(
                    `SELECT id, name, price, stock, active, download_url
                     FROM products
                     WHERE id = $1
                     AND store_id = $2`,
                    [productId, store.id]
                );

                const product = result.rows[0];

                if (
                    !product ||
                    !product.active ||
                    Number(product.stock) <= 0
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

            // EDITAR PRODUTO
            if (interaction.customId === "select_edit_product") {
                return showEditProductModal(
                    interaction,
                    productId
                );
            }

            // EXCLUIR PRODUTO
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

        // ==========================================
        // MODAIS
        // ==========================================

        if (interaction.isModalSubmit()) {

            // CADASTRAR PRODUTO
            if (interaction.customId === "add_product_modal") {
                const name = interaction.fields.getTextInputValue("name");
                const description = interaction.fields.getTextInputValue("description");
                const price = Number(
                    interaction.fields.getTextInputValue("price").replace(",", ".")
                );
                const stock = Number(
                    interaction.fields.getTextInputValue("stock")
                );
                const download = interaction.fields.getTextInputValue("download_url");

                if (
                    !Number.isFinite(price) ||
                    price <= 0 ||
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
                const description = interaction.fields.getTextInputValue("description");
                const price = Number(
                    interaction.fields.getTextInputValue("price").replace(",", ".")
                );
                const stock = Number(
                    interaction.fields.getTextInputValue("stock")
                );
                const download = interaction.fields.getTextInputValue("download_url");

                if (
                    !Number.isFinite(price) ||
                    price <= 0 ||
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
        console.error(
            "Erro na interação:",
            error.response?.data || error
        );

        const message = {
            content: "Ocorreu um erro ao executar esta ação. Verifique os logs do bot.",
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
// ENTRADA E SAÍDA DE SERVIDORES
// ==========================================

client.on("guildCreate", async guild => {
    console.log(
        `CatalogPro adicionado ao servidor: ${guild.name} (${guild.id})`
    );
});

client.on("guildDelete", async guild => {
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
