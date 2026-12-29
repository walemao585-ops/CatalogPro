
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
// CONFIGURAÇÕES GERAIS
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
// VERIFICAR ASSINATURA DO CATALOGPRO
// ==========================================


async function checkStoreSubscription(guildId) {
    console.log("========== TESTE ASSINATURA ==========");
    console.log("Guild ID recebido:", guildId);

    try {
        const result = await pool.query(
            `SELECT
                s.id AS store_id,
                s.name AS store_name,
                s.user_id,
                sub.status,
                sub.expires_at,
                NOW() AS database_time
             FROM stores s
             LEFT JOIN subscriptions sub
                ON sub.user_id = s.user_id
             WHERE s.discord_guild_id = $1`,
            [guildId]
        );

        console.log("Resultado do banco:", result.rows);

        if (!result.rows.length) {
            return { active: false, reason: "store_not_found" };
        }

        if (result.rows.length > 1) {
            console.error("ERRO: Mais de uma loja vinculada ao servidor!");
            return { active: false, reason: "duplicate_stores" };
        }

        const subscription = result.rows[0];

        if (subscription.status !== "active") {
            return { active: false, reason: "inactive" };
        }

        if (
            !subscription.expires_at ||
            new Date(subscription.expires_at).getTime() <= Date.now()
        ) {
            return { active: false, reason: "expired" };
        }

        return { active: true };
    } catch (error) {
        console.error("Erro ao verificar assinatura:", error);
        return { active: false, reason: "database_error" };
    }
}

// ==========================================
// PRODUTOS
// ==========================================


async function getProducts(guildId, page = 0) {
    const limit = 25;
    const offset = Math.max(0, Number(page) || 0) * limit;

    const result = await pool.query(
        `SELECT p.id, p.name, p.description, p.price,
                p.stock, p.active, p.download_url
         FROM products p
         JOIN stores s ON s.id = p.store_id
         WHERE s.discord_guild_id = $1
         ORDER BY p.created_at DESC
         LIMIT $2 OFFSET $3`,
        [guildId, limit, offset]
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
// CONFIGURAÇÕES DOS TICKETS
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

// ==========================================
// PERSONALIZAÇÃO DO CATÁLOGO
// ==========================================

const DEFAULT_CATALOG_SETTINGS = {
    title: "🛒 LOJA OFICIAL - CONFIRA NOSSOS PRODUTOS",
    description: "Selecione abaixo o produto que deseja adquirir para abrir um atendimento privado de compra.",
    pix_message: "⚡ Entrega automática após o pagamento via Pix!",
    color: "#7C3AED",
    banner_url: null,
    footer_text: "Loja oficial"
};

async function getCatalogSettings(storeId) {
    const result = await pool.query(
        `SELECT title, description, pix_message,
                color, banner_url, footer_text
         FROM catalog_settings
         WHERE store_id = $1`,
        [storeId]
    );

    return {
        ...DEFAULT_CATALOG_SETTINGS,
        ...(result.rows[0] || {})
    };
}

async function saveCatalogSettings(storeId, settings) {
    await pool.query(
        `INSERT INTO catalog_settings (
            store_id,
            title,
            description,
            pix_message,
            color,
            banner_url,
            footer_text,
            updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP)
        ON CONFLICT (store_id)
        DO UPDATE SET
            title = EXCLUDED.title,
            description = EXCLUDED.description,
            pix_message = EXCLUDED.pix_message,
            color = EXCLUDED.color,
            banner_url = EXCLUDED.banner_url,
            footer_text = EXCLUDED.footer_text,
            updated_at = CURRENT_TIMESTAMP`,
        [
            storeId,
            settings.title,
            settings.description,
            settings.pix_message,
            settings.color,
            settings.banner_url,
            settings.footer_text
        ]
    );
}

// ==========================================
// PAINEL DE PERSONALIZAÇÃO
// ==========================================

async function showStoreSettings(interaction, edit = false) {
    const store = await getStore(interaction.guildId);

    if (!store) {
        const response = {
            content: "❌ Nenhuma loja está vinculada a este servidor.",
            embeds: [],
            components: []
        };

        return edit
            ? interaction.update(response)
            : interaction.reply({ ...response, ephemeral: true });
    }

    const settings = await getCatalogSettings(store.id);

    const embed = new EmbedBuilder()
        .setColor(settings.color)
        .setAuthor({
            name: "CATALOGPRO • PERSONALIZAÇÃO",
            iconURL: client.user.displayAvatarURL()
        })
        .setTitle("🎨 Personalizar catálogo")
        .setDescription(
            `Configure a aparência da loja **${store.name}**.\n\n` +
            "━━━━━━━━━━━━━━━━━━━━\n\n" +
            "**✏️ Textos do catálogo**\n" +
            "Altere o título, a descrição, a mensagem Pix e o rodapé.\n\n" +
            "**🖼️ Banner**\n" +
            "Configure a imagem de destaque do catálogo.\n\n" +
            "**👁️ Prévia**\n" +
            "Confira como ficará antes de publicar."
        )
        .addFields(
            {
                name: "🎨 Cor atual",
                value: `\`${settings.color}\``,
                inline: true
            },
            {
                name: "🖼️ Banner",
                value: settings.banner_url ? "🟢 Configurado" : "⚪ Não configurado",
                inline: true
            }
        )
        .setFooter({
            text: "CatalogPro • Personalização da loja"
        })
        .setTimestamp();

    const row1 = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId("catalog_edit_text")
            .setLabel("Editar textos")
            .setEmoji("✏️")
            .setStyle(ButtonStyle.Primary),

        new ButtonBuilder()
            .setCustomId("catalog_edit_banner")
            .setLabel("Configurar banner")
            .setEmoji("🖼️")
            .setStyle(ButtonStyle.Secondary)
    );

    const row2 = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId("catalog_preview")
            .setLabel("Visualizar catálogo")
            .setEmoji("👁️")
            .setStyle(ButtonStyle.Success),

        new ButtonBuilder()
            .setCustomId("catalog_reset")
            .setLabel("Restaurar padrão")
            .setEmoji("🔄")
            .setStyle(ButtonStyle.Danger)
    );

    const row3 = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId("back_main")
            .setLabel("Voltar ao painel")
            .setEmoji("↩️")
            .setStyle(ButtonStyle.Secondary)
    );

    const response = {
        embeds: [embed],
        components: [row1, row2, row3]
    };

    return edit
        ? interaction.update(response)
        : interaction.reply({ ...response, ephemeral: true });
}

// ==========================================
// MODAL: EDITAR TEXTOS DO CATÁLOGO
// ==========================================

async function showCatalogTextModal(interaction) {
    const store = await getStore(interaction.guildId);

    if (!store) {
        return interaction.reply({
            content: "Loja não encontrada.",
            ephemeral: true
        });
    }

    const settings = await getCatalogSettings(store.id);

    const modal = new ModalBuilder()
        .setCustomId("catalog_text_modal")
        .setTitle("Personalizar catálogo");

    const title = new TextInputBuilder()
        .setCustomId("title")
        .setLabel("Título do catálogo")
        .setStyle(TextInputStyle.Short)
        .setValue(String(settings.title).substring(0, 100))
        .setMaxLength(100)
        .setRequired(true);

    const description = new TextInputBuilder()
        .setCustomId("description")
        .setLabel("Descrição do catálogo")
        .setStyle(TextInputStyle.Paragraph)
        .setValue(String(settings.description).substring(0, 4000))
        .setMaxLength(4000)
        .setRequired(true);

    const pixMessage = new TextInputBuilder()
        .setCustomId("pix_message")
        .setLabel("Mensagem de entrega / Pix")
        .setStyle(TextInputStyle.Short)
        .setValue(String(settings.pix_message).substring(0, 500))
        .setMaxLength(500)
        .setRequired(true);

    const color = new TextInputBuilder()
        .setCustomId("color")
        .setLabel("Cor hexadecimal (ex: #7C3AED)")
        .setStyle(TextInputStyle.Short)
        .setValue(String(settings.color))
        .setMaxLength(7)
        .setRequired(true);

    const footer = new TextInputBuilder()
        .setCustomId("footer_text")
        .setLabel("Texto do rodapé")
        .setStyle(TextInputStyle.Short)
        .setValue(String(settings.footer_text).substring(0, 200))
        .setMaxLength(200)
        .setRequired(true);

    modal.addComponents(
        new ActionRowBuilder().addComponents(title),
        new ActionRowBuilder().addComponents(description),
        new ActionRowBuilder().addComponents(pixMessage),
        new ActionRowBuilder().addComponents(color),
        new ActionRowBuilder().addComponents(footer)
    );

    return interaction.showModal(modal);
}

// ==========================================
// MODAL: BANNER DO CATÁLOGO
// ==========================================

async function showCatalogBannerModal(interaction) {
    const store = await getStore(interaction.guildId);

    if (!store) {
        return interaction.reply({
            content: "Loja não encontrada.",
            ephemeral: true
        });
    }

    const settings = await getCatalogSettings(store.id);

    const modal = new ModalBuilder()
        .setCustomId("catalog_banner_modal")
        .setTitle("Banner do catálogo");

    const banner = new TextInputBuilder()
        .setCustomId("banner_url")
        .setLabel("URL HTTPS da imagem (vazio para remover)")
        .setStyle(TextInputStyle.Short)
        .setPlaceholder("https://exemplo.com/banner.png")
        .setValue(String(settings.banner_url || "").substring(0, 4000))
        .setMaxLength(4000)
        .setRequired(false);

    modal.addComponents(
        new ActionRowBuilder().addComponents(banner)
    );

    return interaction.showModal(modal);
}

// ==========================================
// PRÉVIA DO CATÁLOGO
// ==========================================

async function showCatalogPreview(interaction) {
    const store = await getStore(interaction.guildId);

    if (!store) {
        return interaction.reply({
            content: "Loja não encontrada.",
            ephemeral: true
        });
    }

    const settings = await getCatalogSettings(store.id);

    const embed = new EmbedBuilder()
        .setColor(settings.color)
        .setDescription(
            `**${settings.title}**\n\n` +
            `${settings.description}\n\n` +
            `*${settings.pix_message}*`
        )
        .setFooter({
            text: `${store.name} • ${settings.footer_text}`
        })
        .setTimestamp();

    if (settings.banner_url) {
        embed.setImage(settings.banner_url);
    }

    return interaction.reply({
        content: "👁️ **Prévia do seu catálogo:**",
        embeds: [embed],
        ephemeral: true
    });
}

// ==========================================
// FUNÇÕES AUXILIARES
// ==========================================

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
// FECHAMENTO AUTOMÁTICO DE TICKETS PAGOS
// ==========================================

let closingTickets = false;

async function closeExpiredPaidTickets() {
    if (closingTickets) return;

    closingTickets = true;

    try {
        const result = await pool.query(
            `SELECT id, discord_channel_id
             FROM orders
             WHERE status = 'approved'
             AND ticket_close_at IS NOT NULL
             AND ticket_close_at <= NOW()
             ORDER BY ticket_close_at ASC
             LIMIT 20`
        );

        for (const order of result.rows) {
            try {
                const channel = await client.channels
                    .fetch(order.discord_channel_id)
                    .catch(() => null);

                if (channel) {
                    await channel.delete(
                        "Pedido pago - fechamento automático após 5 minutos"
                    );
                }

                await pool.query(
                    `UPDATE orders
                     SET ticket_close_at = NULL
                     WHERE id = $1`,
                    [order.id]
                );

                console.log(
                    `Ticket do pedido ${order.id} fechado automaticamente.`
                );

            } catch (error) {
                console.error(
                    `Erro ao fechar ticket do pedido ${order.id}:`,
                    error.message
                );
            }
        }

    } catch (error) {
        console.error(
            "Erro no fechamento automático:",
            error
        );
    } finally {
        closingTickets = false;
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
            .setLabel("Ver código Pix")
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


async function showProductManager(interaction, edit = false) {
    const store = await getStore(interaction.guildId);

    if (!store) {
        const response = {
            content: "Nenhuma loja está vinculada a este servidor.",
            embeds: [],
            components: []
        };

        return edit
            ? interaction.update(response)
            : interaction.reply({ ...response, ephemeral: true });
    }

    const products = await getProducts(interaction.guildId);

    const description = products.length
        ? products.slice(0, 12).map((p, i) =>
            `**${i + 1}. ${p.name}**\n` +
            `💰 ${formatPrice(p.price)} • ` +
            `📦 Estoque: ${p.stock ?? 0} • ` +
            `${p.active ? "🟢 Ativo" : "🔴 Inativo"}`
        ).join("\n\n")
        : "Nenhum produto cadastrado ainda.";

    const embed = new EmbedBuilder()
        .setColor("#7C3AED")
        .setAuthor({
            name: "CatalogPro • Gerenciamento",
            iconURL: client.user.displayAvatarURL()
        })
        .setTitle("📦 Gerenciar produtos")
        .setDescription(
            `Gerencie os produtos da loja **${store.name}**.\n\n` +
            description
        )
        .addFields({
            name: "Total de produtos",
            value: `${products.length}/25`,
            inline: true
        })
        .setFooter({
            text: "CatalogPro • Painel administrativo"
        })
        .setTimestamp();

    const actionRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId("add_product")
            .setLabel("Adicionar")
            .setEmoji("➕")
            .setStyle(ButtonStyle.Success),

        new ButtonBuilder()
            .setCustomId("edit_product_menu")
            .setLabel("Editar")
            .setEmoji("✏️")
            .setStyle(ButtonStyle.Primary)
            .setDisabled(products.length === 0),

        new ButtonBuilder()
            .setCustomId("delete_product_menu")
            .setLabel("Excluir")
            .setEmoji("🗑️")
            .setStyle(ButtonStyle.Danger)
            .setDisabled(products.length === 0),

        new ButtonBuilder()
            .setCustomId("back_main")
            .setLabel("Voltar")
            .setEmoji("↩️")
            .setStyle(ButtonStyle.Secondary)
    );

    const response = {
        embeds: [embed],
        components: [actionRow]
    };

    return edit
        ? interaction.update(response)
        : interaction.reply({ ...response, ephemeral: true });
}

// ==========================================
// MODAL DE CADASTRO DE PRODUTO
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
// MODAL DE EDIÇÃO DE PRODUTO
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
        .setValue(String(product.name).substring(0, 100))
        .setRequired(true);

    const description = new TextInputBuilder()
        .setCustomId("description")
        .setLabel("Descrição")
        .setStyle(TextInputStyle.Paragraph)
        .setValue(String(product.description || "").substring(0, 4000))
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
        .setValue(String(product.download_url || "").substring(0, 4000))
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

    const result = await pool.query(
        `SELECT COUNT(*)::int AS total
         FROM products
         WHERE store_id = $1
         AND active = true
         AND stock > 0`,
        [store.id]
    );

    const total = result.rows[0].total;

    if (total === 0) {
        return interaction.reply({
            content: "Você ainda não possui produtos ativos com estoque disponível para publicar.",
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
            `🏪 Loja: **${store.name}**\n` +
            `📦 Produtos disponíveis: **${total}**\n\n` +
            "Escolha o canal onde seus clientes poderão visualizar e comprar seus produtos.",
        components: [
            new ActionRowBuilder().addComponents(channelMenu)
        ],
        ephemeral: true
    });
}

// ==========================================
// PUBLICAR CATÁLOGO
// ==========================================

async function publishCatalog(interaction) {
    await interaction.deferReply({
        ephemeral: true
    });

    const store = await getStore(interaction.guildId);

    if (!store) {
        return interaction.editReply(
            "Nenhuma loja vinculada a este servidor."
        );
    }

    const channelId = interaction.values[0];

    const channel = await interaction.guild.channels
        .fetch(channelId)
        .catch(() => null);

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

    // BUSCAR TODOS OS PRODUTOS DISPONÍVEIS
    const result = await pool.query(
        `SELECT id, name, price, stock
         FROM products
         WHERE store_id = $1
         AND active = true
         AND stock > 0
         ORDER BY created_at DESC`,
        [store.id]
    );

    const availableProducts = result.rows;

    if (!availableProducts.length) {
        return interaction.editReply(
            "Não existem produtos ativos com estoque disponível para compra."
        );
    }

    // CARREGAR PERSONALIZAÇÃO
    const settings = await getCatalogSettings(store.id);

    // EMBED DO CATÁLOGO
    const embed = new EmbedBuilder()
        .setColor(settings.color)
        .setDescription(
            `**${settings.title}**\n\n` +
            `${settings.description}\n\n` +
            `*${settings.pix_message}*`
        )
        .setFooter({
            text: `${store.name} • ${settings.footer_text}`
        })
        .setTimestamp();

    if (settings.banner_url) {
        embed.setImage(settings.banner_url);
    }

    // CRIAR UM MENU PARA CADA GRUPO DE 25 PRODUTOS
    const menuRows = [];

    for (
        let start = 0;
        start < availableProducts.length;
        start += 25
    ) {
        const group = availableProducts.slice(start, start + 25);

        const menu = new StringSelectMenuBuilder()
            .setCustomId(`buy_product_select_${menuRows.length}`)
            .setPlaceholder(
                `🛒 Produtos ${start + 1} até ${start + group.length}`
            )
            .addOptions(
                group.map(product => ({
                    label: String(product.name).substring(0, 100),
                    description:
                        `${formatPrice(product.price)} | Estoque: ${product.stock}`
                            .substring(0, 100),
                    value: String(product.id)
                }))
            );

        menuRows.push(
            new ActionRowBuilder().addComponents(menu)
        );
    }

    // O DISCORD PERMITE ATÉ 5 MENUS POR MENSAGEM
    // CADA MENU PODE TER ATÉ 25 PRODUTOS
    // PORTANTO: ATÉ 125 PRODUTOS POR MENSAGEM

    let messagesSent = 0;

    for (let i = 0; i < menuRows.length; i += 5) {
        const rows = menuRows.slice(i, i + 5);

        await channel.send({
            embeds: [embed],
            components: rows,
            allowedMentions: {
                parse: []
            }
        });

        messagesSent++;
    }

    return interaction.editReply(
        `✅ **Catálogo publicado com sucesso!**\n\n` +
        `🏪 Loja: **${store.name}**\n` +
        `📍 Canal: ${channel}\n` +
        `📦 Produtos disponíveis: **${availableProducts.length}**\n` +
        `📋 Menus criados: **${menuRows.length}**\n` +
        `💬 Mensagens publicadas: **${messagesSent}**`
    );
}

// ==========================================
// INTERAÇÕES DO DISCORD
// ==========================================


async function showMainPanel(interaction, edit = false) {
    const store = await getStore(interaction.guildId);

    if (!store) {
        const response = {
            content: "Nenhuma loja está vinculada a este servidor.",
            embeds: [],
            components: []
        };

        return edit
            ? interaction.update(response)
            : interaction.reply({ ...response, ephemeral: true });
    }

    const embed = new EmbedBuilder()
        .setColor("#7C3AED")
        .setAuthor({
            name: "CatalogPro • Central de Gerenciamento",
            iconURL: client.user.displayAvatarURL()
        })
        .setTitle("Painel da sua loja")
        .setDescription(
            `Bem-vindo ao painel de gerenciamento da **${store.name}**!\n\n` +
            "Selecione abaixo uma área para administrar sua loja."
        )
        .addFields(
            {
                name: "📦 Produtos",
                value: "Cadastre, edite e remova produtos.",
                inline: true
            },
            {
                name: "🛒 Pedidos",
                value: "Consulte os pedidos realizados.",
                inline: true
            },
            {
                name: "🎨 Catálogo",
                value: "Personalize a aparência da sua loja.",
                inline: true
            },
            {
                name: "📢 Publicação",
                value: "Escolha onde publicar seu catálogo.",
                inline: true
            }
        )
        .setFooter({
            text: "CatalogPro • Sistema de gerenciamento"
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
            .setLabel("Personalizar catálogo")
            .setEmoji("🎨")
            .setStyle(ButtonStyle.Secondary),

        new ButtonBuilder()
            .setCustomId("create_catalog")
            .setLabel("Publicar catálogo")
            .setEmoji("📢")
            .setStyle(ButtonStyle.Success)
    );

    const response = {
        embeds: [embed],
        components: [row1, row2]
    };

    return edit
        ? interaction.update(response)
        : interaction.reply({ ...response, ephemeral: true });
}



async function showProductManager(interaction, edit = false, page = 0) {
    const store = await getStore(interaction.guildId);

    if (!store) {
        const response = {
            content: "Nenhuma loja está vinculada a este servidor.",
            embeds: [],
            components: []
        };

        return edit
            ? interaction.update(response)
            : interaction.reply({ ...response, ephemeral: true });
    }

    const limit = 25;

    const countResult = await pool.query(
        `SELECT COUNT(*)::int AS total
         FROM products p
         JOIN stores s ON s.id = p.store_id
         WHERE s.discord_guild_id = $1`,
        [interaction.guildId]
    );

    const total = countResult.rows[0].total;
    const totalPages = Math.max(1, Math.ceil(total / limit));

    page = Math.max(0, Math.min(Number(page) || 0, totalPages - 1));

    const products = await getProducts(interaction.guildId, page);

    const productList = products.length
        ? products.map((product, index) => {
            const status = product.active ? "🟢 Ativo" : "🔴 Inativo";
            const stock = product.stock === null || product.stock === undefined
                ? "Ilimitado"
                : product.stock;

            return `\`${String((page * limit) + index + 1).padStart(2, "0")}\` **${product.name}**\n` +
                `└ ${formatPrice(product.price)} • Estoque: ${stock} • ${status}`;
        }).join("\n\n")
        : "Nenhum produto cadastrado ainda.";

    const embed = new EmbedBuilder()
        .setColor("#7C3AED")
        .setAuthor({
            name: "CatalogPro • Gerenciamento de Produtos",
            iconURL: client.user.displayAvatarURL()
        })
        .setTitle("📦 Produtos da loja")
        .setDescription(
            `Gerencie os produtos cadastrados em **${store.name}**.\n\n` +
            `**Total:** ${total} produto(s)\n` +
            `**Página:** ${page + 1}/${totalPages}\n\n` +
            "━━━━━━━━━━━━━━━━━━━━\n\n" +
            productList
        )
        .setFooter({
            text: "CatalogPro • Gerenciamento de produtos"
        })
        .setTimestamp();

    const actionRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId("add_product")
            .setLabel("Adicionar")
            .setEmoji("➕")
            .setStyle(ButtonStyle.Success),

        new ButtonBuilder()
            .setCustomId("edit_product_menu")
            .setLabel("Editar")
            .setEmoji("✏️")
            .setStyle(ButtonStyle.Primary)
            .setDisabled(total === 0),

        new ButtonBuilder()
            .setCustomId("delete_product_menu")
            .setLabel("Excluir")
            .setEmoji("🗑️")
            .setStyle(ButtonStyle.Danger)
            .setDisabled(total === 0),

        new ButtonBuilder()
            .setCustomId("back_main")
            .setLabel("Voltar")
            .setEmoji("↩️")
            .setStyle(ButtonStyle.Secondary)
    );

    const components = [actionRow];

    if (totalPages > 1) {
        const navigationRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`product_page_${page - 1}`)
                .setLabel("Anterior")
                .setEmoji("◀️")
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(page === 0),

            new ButtonBuilder()
                .setCustomId(`product_page_${page + 1}`)
                .setLabel("Próxima")
                .setEmoji("▶️")
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(page >= totalPages - 1)
        );

        components.push(navigationRow);
    }

    const response = {
        embeds: [embed],
        components
    };

    return edit
        ? interaction.update(response)
        : interaction.reply({ ...response, ephemeral: true });
}

client.on("interactionCreate", async interaction => {
    try {

                // ==========================================
        // IDENTIFICAR TIPO DE INTERAÇÃO
        // ==========================================

        const isCustomerPurchase =
            interaction.isStringSelectMenu() &&
            interaction.customId.startsWith("buy_product_select");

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

        // ==========================================
        // BLOQUEIO DE ASSINATURA
        // ==========================================

        // Clientes podem continuar usando tickets já existentes.
        // As demais funções exigem assinatura ativa.

        if (interaction.guildId && !isTicketAction) {
            const subscription = await checkStoreSubscription(
                interaction.guildId
            );

            if (!subscription.active) {
                const message =
                    "🔒 **CatalogPro bloqueado**\n\n" +
                    "A assinatura desta loja não está ativa ou venceu.\n\n" +
                    "🌐 **Entre no site para ativar ou renovar o bot:**\n" +
                    "https://catalogpro-production.up.railway.app/login.html";

                if (interaction.deferred || interaction.replied) {
                    return interaction.followUp({
                        content: message,
                        ephemeral: true
                    });
                }

                return interaction.reply({
                    content: message,
                    ephemeral: true
                });
            }
        }

        // ==========================================
        // PROTEÇÃO ADMINISTRATIVA
        // ==========================================

        if (
            (interaction.isChatInputCommand() || isComponent) &&
            !isCustomerPurchase &&
            !isTicketAction &&
            !isAdmin(interaction)
        ) {
            return interaction.reply({
                content: "Você precisa ter permissão de Gerenciar Servidor para usar esta função.",
                ephemeral: true
            });
        }

      // ==================================
      // COMANDO /PAINEL
      // ==================================

           if (interaction.isChatInputCommand()) {
           if (interaction.commandName === "painel") {
               return showMainPanel(interaction);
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

// PAGINAÇÃO DO GERENCIAMENTO DE PRODUTOS
if (interaction.customId.startsWith("product_page_")) {
    const page = Number(
        interaction.customId.replace("product_page_", "")
    );

    if (!Number.isInteger(page) || page < 0) {
        return interaction.reply({
            content: "Página inválida.",
            ephemeral: true
        });
    }

    return showProductManager(interaction, true, page);
}

            // VOLTAR AO MENU PRINCIPAL
            if (interaction.customId === "back_main") {
                return showMainPanel(interaction, true);
            }

            // GERENCIAR PRODUTOS
            if (interaction.customId === "manage_products") {
                return showProductManager(interaction, true);
            }

            // PUBLICAR CATÁLOGO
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
                    .setColor("#7C3AED")
                    .setTitle("🛒 Pedidos da loja")
                    .setDescription(description.substring(0, 4000))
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

            // ==================================
            // CONFIGURAÇÕES DO CATÁLOGO
            // ==================================

            if (interaction.customId === "store_settings") {
                return showStoreSettings(interaction, true);
            }

            if (interaction.customId === "catalog_edit_text") {
                return showCatalogTextModal(interaction);
            }

            if (interaction.customId === "catalog_edit_banner") {
                return showCatalogBannerModal(interaction);
            }

            if (interaction.customId === "catalog_preview") {
                return showCatalogPreview(interaction);
            }

            if (interaction.customId === "catalog_reset") {
                const store = await getStore(interaction.guildId);

                if (!store) {
                    return interaction.reply({
                        content: "Loja não encontrada.",
                        ephemeral: true
                    });
                }

                await pool.query(
                    `DELETE FROM catalog_settings
                     WHERE store_id = $1`,
                    [store.id]
                );

                return interaction.reply({
                    content: "✅ As configurações do catálogo foram restauradas para o padrão.",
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

                // ==========================================
                // PIX COPIA E COLA - CATALOGPRO PREMIUM
                // ==========================================

if (interaction.customId === "copy_pix_code") {

    if (!order.pix_qr_code) {
        return interaction.editReply({
            content: "❌ Código Pix indisponível. Entre em contato com o suporte.",
            embeds: [],
            components: []
        });
    }

    const embedPix = new EmbedBuilder()
        .setColor(0x8965FF)
        .setTitle("⚡ PAGAMENTO VIA PIX")
        .setDescription(
            "Realize o pagamento utilizando o código Pix abaixo."
        )
        .addFields(
            {
                name: "🛒 Produto",
                value: `**${order.product_name}**`,
                inline: false
            },
            {
                name: "💰 Valor",
                value: `**${formatPrice(order.price)}**`,
                inline: true
            },
            {
                name: "🟡 Status",
                value: "**Aguardando pagamento**",
                inline: true
            },
            {
                name: "📌 Como pagar",
                value:
                    "1️⃣ Copie o código Pix abaixo.\n" +
                    "2️⃣ Abra o aplicativo do seu banco.\n" +
                    "3️⃣ Escolha **Pix Copia e Cola**.\n" +
                    "4️⃣ Confirme o pagamento.\n" +
                    "5️⃣ Volte ao ticket e clique em **Verificar Pagamento**.",
                inline: false
            }
        )
        .setFooter({
            text: "CatalogPro • Pagamento seguro"
        })
        .setTimestamp();

    await interaction.editReply({
        content: "",
        embeds: [embedPix],
        components: []
    });

        return interaction.followUp({
        content:
            "📋 **SEU CÓDIGO PIX** *(Toque em cima para copiar)*\n" +
            `\`${order.pix_qr_code}\``,
        ephemeral: true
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
                            `⏳ Pagamento ainda não aprovado.`
                        );
                    }

                    const updated = await pool.query(
    `UPDATE orders
     SET status = 'approved',
         ticket_close_at = NOW() + INTERVAL '5 minutes'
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
            if (interaction.customId.startsWith("buy_product_select")) {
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

            // SALVAR TEXTOS DO CATÁLOGO
            if (interaction.customId === "catalog_text_modal") {
                const store = await getStore(interaction.guildId);

                if (!store) {
                    return interaction.reply({
                        content: "Loja não encontrada.",
                        ephemeral: true
                    });
                }

                const title = interaction.fields.getTextInputValue("title").trim();
                const description = interaction.fields.getTextInputValue("description").trim();
                const pixMessage = interaction.fields.getTextInputValue("pix_message").trim();
                const color = interaction.fields.getTextInputValue("color").trim();
                const footer = interaction.fields.getTextInputValue("footer_text").trim();

                if (!title || !description || !pixMessage || !footer) {
                    return interaction.reply({
                        content: "Preencha todos os campos obrigatórios.",
                        ephemeral: true
                    });
                }

                if (!/^#[0-9A-Fa-f]{6}$/.test(color)) {
                    return interaction.reply({
                        content: "❌ Cor inválida. Utilize o formato hexadecimal, por exemplo: #7C3AED",
                        ephemeral: true
                    });
                }

                if (
                    title.length +
                    description.length +
                    pixMessage.length +
                    footer.length > 4096
                ) {
                    return interaction.reply({
                        content: "❌ Os textos ficaram grandes demais para o Discord. Reduza um pouco a descrição ou os outros campos.",
                        ephemeral: true
                    });
                }

                const currentSettings = await getCatalogSettings(store.id);

                await saveCatalogSettings(store.id, {
                    ...currentSettings,
                    title,
                    description,
                    pix_message: pixMessage,
                    color,
                    footer_text: footer
                });

                return interaction.reply({
                    content: "✅ **Personalização salva!**\n\nAs alterações serão utilizadas na próxima publicação do catálogo.",
                    ephemeral: true
                });
            }

            // SALVAR BANNER
            if (interaction.customId === "catalog_banner_modal") {
                const store = await getStore(interaction.guildId);

                if (!store) {
                    return interaction.reply({
                        content: "Loja não encontrada.",
                        ephemeral: true
                    });
                }

                const bannerUrl = interaction.fields
                    .getTextInputValue("banner_url")
                    .trim();

                if (bannerUrl) {
                    let validUrl = false;

                    try {
                        const parsedUrl = new URL(bannerUrl);

                        validUrl =
                            parsedUrl.protocol === "https:" &&
                            /\.(png|jpe?g|gif|webp)$/i.test(parsedUrl.pathname);
                    } catch {
                        validUrl = false;
                    }

                    if (!validUrl) {
                        return interaction.reply({
                            content: "❌ Link inválido. Utilize uma URL HTTPS terminando em PNG, JPG, JPEG, GIF ou WEBP.",
                            ephemeral: true
                        });
                    }
                }

                const currentSettings = await getCatalogSettings(store.id);

                await saveCatalogSettings(store.id, {
                    ...currentSettings,
                    banner_url: bannerUrl || null
                });

                return interaction.reply({
                    content: bannerUrl
                        ? "✅ Banner salvo! Ele aparecerá na próxima publicação do catálogo."
                        : "✅ Banner removido com sucesso!",
                    ephemeral: true
                });
            }

                        // ==========================================
            // CADASTRAR PRODUTO COM LIMITE DO PLANO
            // ==========================================

            if (interaction.customId === "add_product_modal") {
                const name = interaction.fields
                    .getTextInputValue("name")
                    .trim();

                const description = interaction.fields
                    .getTextInputValue("description")
                    .trim();

                const price = Number(
                    interaction.fields
                        .getTextInputValue("price")
                        .replace(",", ".")
                );

                const stock = Number(
                    interaction.fields.getTextInputValue("stock")
                );

                const download = interaction.fields
                    .getTextInputValue("download_url")
                    .trim();

                if (!name) {
                    return interaction.reply({
                        content: "Informe o nome do produto.",
                        ephemeral: true
                    });
                }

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

                const clientDb = await pool.connect();

                try {
                    await clientDb.query("BEGIN");

                    // Impede cadastros simultâneos de ultrapassarem o limite.
                    // Usa a mesma chave de bloqueio da rota de produtos.
                    await clientDb.query(
                        "SELECT pg_advisory_xact_lock(hashtext($1))",
                        [`products-store-${store.id}`]
                    );

                    // Consultar plano e validade da assinatura.
                    const planResult = await clientDb.query(
                        `SELECT
                            sub.plan,
                            sub.status,
                            sub.expires_at
                         FROM stores s
                         JOIN subscriptions sub
                            ON sub.user_id = s.user_id
                         WHERE s.id = $1
                         AND s.discord_guild_id = $2
                         FOR UPDATE OF sub`,
                        [
                            store.id,
                            interaction.guildId
                        ]
                    );

                    const subscription = planResult.rows[0];

                    if (
                        !subscription ||
                        subscription.status !== "active" ||
                        !subscription.expires_at ||
                        new Date(subscription.expires_at).getTime() <= Date.now()
                    ) {
                        await clientDb.query("ROLLBACK");

                        return interaction.reply({
                            content:
                                "🔒 A assinatura da loja não está ativa ou venceu. " +
                                "Renove sua assinatura no site para cadastrar produtos.",
                            ephemeral: true
                        });
                    }

                    // Limites de produtos por plano.
                    const PLAN_LIMITS = {
                        basico: 10,
                        popular: 50,
                        pro: Infinity
                    };

                    const planNames = {
                        basico: "Básico",
                        popular: "Popular",
                        pro: "Pro"
                    };

                    const limit = PLAN_LIMITS[subscription.plan];

                    if (limit === undefined) {
                        await clientDb.query("ROLLBACK");

                        return interaction.reply({
                            content: "Não foi possível identificar o plano da sua assinatura.",
                            ephemeral: true
                        });
                    }

                    // Contar todos os produtos, inclusive os inativos.
                    const countResult = await clientDb.query(
                        `SELECT COUNT(*)::int AS total
                         FROM products
                         WHERE store_id = $1`,
                        [store.id]
                    );

                    const totalProducts = countResult.rows[0].total;

                    // Bloquear quando o limite for atingido.
                    if (
                        limit !== Infinity &&
                        totalProducts >= limit
                    ) {
                        await clientDb.query("ROLLBACK");

                        return interaction.reply({
                            content:
                                `🚫 **Limite de produtos atingido!**\n\n` +
                                `Seu plano **${planNames[subscription.plan]}** permite cadastrar até **${limit} produtos por loja**.\n\n` +
                                `Produtos cadastrados: **${totalProducts}/${limit}**.\n\n` +
                                "Faça upgrade do seu plano pelo site para aumentar esse limite.",
                            ephemeral: true
                        });
                    }

                    // Cadastrar produto.
                    await clientDb.query(
                        `INSERT INTO products (
                            store_id,
                            name,
                            description,
                            price,
                            stock,
                            download_url
                        )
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

                    await clientDb.query("COMMIT");

                    const newTotal = totalProducts + 1;

                    const limitText = limit === Infinity
                        ? "Ilimitado"
                        : `${newTotal}/${limit}`;

                    return interaction.reply({
                        content:
                            `✅ Produto **${name}** cadastrado com sucesso!\n\n` +
                            `📦 Produtos cadastrados nesta loja: **${limitText}**`,
                        ephemeral: true
                    });

                } catch (error) {
                    await clientDb.query("ROLLBACK").catch(() => {});
                    throw error;

                                } finally {
                    clientDb.release();
                }
            } // Fecha add_product_modal

        } // Fecha interaction.isModalSubmit()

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
    if (!process.env.DISCORD_BOT_TOKEN || !process.env.DISCORD_CLIENT_ID) {
        throw new Error(
            "DISCORD_BOT_TOKEN ou DISCORD_CLIENT_ID não configurado no .env"
        );
    }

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

// Verifica tickets pagos a cada 15 segundos
setInterval(() => {
    closeExpiredPaidTickets();
}, 15000);

console.log("Fechamento automático de tickets ativado.");
}

process.on("unhandledRejection", error => {
    console.error("ERRO NÃO TRATADO:", error);
});

process.on("uncaughtException", error => {
    console.error("ERRO CRÍTICO:", error);
});

client.on("error", error => {
    console.error("ERRO DO DISCORD:", error);
});

client.on("shardDisconnect", (event, shardId) => {
    console.error(`Bot desconectado. Shard: ${shardId}`, event);
});

client.on("shardReconnecting", shardId => {
    console.log(`Reconectando ao Discord. Shard: ${shardId}`);
});

startBot().catch(error => {
    console.error("ERRO AO INICIAR O CATALOGPRO:");
    console.error(error);
});
