
const token = localStorage.getItem("catalogpro_token");

if (!token) {
    window.location.href = "/login.html";
}

// ======================================
// API
// ======================================


async function apiRequest(url, options = {}) {
    const currentToken = localStorage.getItem("catalogpro_token");

    if (!currentToken) {
        window.location.href = "/login.html";
        throw new Error("Sessão não encontrada.");
    }

    const isFormData = options.body instanceof FormData;

    const response = await fetch(url, {
        ...options,
        headers: {
            ...(isFormData ? {} : { "Content-Type": "application/json" }),
            Authorization: `Bearer ${currentToken}`,
            ...options.headers
        }
    });

    if (response.status === 401) {
        localStorage.removeItem("catalogpro_token");
        window.location.href = "/login.html";
        throw new Error("Sessão expirada.");
    }

    const contentType = response.headers.get("content-type") || "";

    let data = {};

    if (contentType.includes("application/json")) {
        data = await response.json();
    } else {
        const text = await response.text();
        data = { error: text || "Resposta inválida do servidor." };
    }

    if (!response.ok) {
        throw new Error(data.error || "Erro na requisição.");
    }

    return data;
}

// ======================================
// ATIVIDADE DO USUÁRIO
// ======================================

async function sendActivityHeartbeat() {
    try {
        await apiRequest("/api/activity/heartbeat", {
            method: "POST"
        });
    } catch (error) {
        console.warn("Falha ao atualizar atividade:", error.message);
    }
}

sendActivityHeartbeat();
setInterval(sendActivityHeartbeat, 60 * 1000);

// ======================================
// MONITORAMENTO DE ATIVIDADE
// ======================================

async function sendActivityHeartbeat() {
    try {
        await apiRequest("/api/activity/heartbeat", {
            method: "POST"
        });
    } catch (error) {
        console.warn("Não foi possível atualizar atividade:", error.message);
    }
}

sendActivityHeartbeat();

setInterval(() => {
    sendActivityHeartbeat();
}, 60 * 1000);

// ======================================
// FOTO DE PERFIL
// ======================================

function updateProfileImages(imageUrl, name) {
    const initial = (name || "C").charAt(0).toUpperCase();

    const headerImage = document.getElementById("headerProfileImage");
    const headerLetter = document.getElementById("headerAvatarLetter");
    const settingsImage = document.getElementById("settingsProfileImage");
    const settingsLetter = document.getElementById("settingsAvatarLetter");
    const displayName = document.getElementById("profileDisplayName");

    if (displayName) displayName.textContent = name || "Minha conta";
    if (headerLetter) headerLetter.textContent = initial;
    if (settingsLetter) settingsLetter.textContent = initial;

    if (imageUrl) {
        const finalUrl = `${imageUrl}${imageUrl.includes("?") ? "&" : "?"}t=${Date.now()}`;

        if (headerImage) {
            headerImage.src = finalUrl;
            headerImage.hidden = false;
        }

        if (settingsImage) {
            settingsImage.src = finalUrl;
            settingsImage.hidden = false;
        }

        if (headerLetter) headerLetter.hidden = true;
        if (settingsLetter) settingsLetter.hidden = true;
    } else {
        if (headerImage) {
            headerImage.removeAttribute("src");
            headerImage.hidden = true;
        }

        if (settingsImage) {
            settingsImage.removeAttribute("src");
            settingsImage.hidden = true;
        }

        if (headerLetter) headerLetter.hidden = false;
        if (settingsLetter) settingsLetter.hidden = false;
    }
}


async function loadProfile() {
    const nameElement = document.getElementById("settingsProfileName");
    const emailElement = document.getElementById("settingsProfileEmail");
    const nameInput = document.getElementById("settingsName");
    const emailInput = document.getElementById("settingsEmail");
    const accountName = document.getElementById("settingsAccountName");
    const accountEmail = document.getElementById("settingsAccountEmail");

    try {
        const data = await apiRequest("/api/profile/me");
        const user = data?.user || data?.profile || data;

        if (!user || (!user.name && !user.email)) {
            throw new Error("A API não retornou os dados do usuário.");
        }

        const name = user.name || "Minha conta";
        const email = user.email || "";

        if (nameElement) nameElement.textContent = name;
        if (emailElement) emailElement.textContent = email;

        if (nameInput) nameInput.value = name;
        if (emailInput) emailInput.value = email;

        if (accountName) accountName.textContent = name;
        if (accountEmail) accountEmail.textContent = email;

        updateProfileImages(
            user.profile_image || user.profileImage || null,
            name
        );

    } catch (error) {
        console.error("Erro ao carregar perfil:", error);

        if (nameElement) nameElement.textContent = "Não foi possível carregar";
        if (emailElement) emailElement.textContent = "Verifique sua conexão.";
        if (accountName) accountName.textContent = "Indisponível";
        if (accountEmail) accountEmail.textContent = "Indisponível";
    }
}

// ======================================
// UPLOAD DE FOTO DE PERFIL
// ======================================

const profileImageInput = document.getElementById("profileImageInput");

if (profileImageInput) {
    profileImageInput.addEventListener("change", async () => {
        const file = profileImageInput.files[0];

        if (!file) return;

        const message = document.getElementById("profileUploadMessage");

        const allowedTypes = [
            "image/jpeg",
            "image/png",
            "image/webp"
        ];

        if (!allowedTypes.includes(file.type)) {
            if (message) {
                message.textContent = "Escolha uma imagem JPG, PNG ou WEBP.";
                message.style.color = "#ff6464";
            }

            profileImageInput.value = "";
            return;
        }

        if (file.size > 3 * 1024 * 1024) {
            if (message) {
                message.textContent = "A imagem deve ter no máximo 3 MB.";
                message.style.color = "#ff6464";
            }

            profileImageInput.value = "";
            return;
        }

        const formData = new FormData();
        formData.append("profileImage", file);

        if (message) {
            message.textContent = "Enviando sua foto...";
            message.style.color = "#a0a8c0";
        }

        try {
            const response = await fetch("/api/profile/upload", {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${token}`
                },
                body: formData
            });

            if (response.status === 401) {
                localStorage.removeItem("catalogpro_token");
                window.location.href = "/login.html";
                return;
            }

            const data = await response.json();

            if (!response.ok) {
                throw new Error(data.error || "Erro ao enviar imagem.");
            }

            updateProfileImages(
                data.profileImage,
                document.getElementById("settingsProfileName")?.textContent || "Minha conta"
            );

            if (message) {
                message.textContent = "Foto de perfil atualizada com sucesso!";
                message.style.color = "#36d399";
            }

        } catch (error) {
            console.error("Erro no upload:", error);

            if (message) {
                message.textContent = error.message;
                message.style.color = "#ff6464";
            }
        } finally {
            profileImageInput.value = "";
        }
    });
}

// ======================================
// COPIAR CATÁLOGO
// ======================================

async function copyStoreLink(slug, button) {
    const url = `${window.location.origin}/catalog.html?loja=${encodeURIComponent(slug)}`;

    try {
        await navigator.clipboard.writeText(url);

        button.textContent = "Copiado!";
        button.classList.add("copied");

        setTimeout(() => {
            button.textContent = "Copiar catálogo";
            button.classList.remove("copied");
        }, 2000);

    } catch (error) {
        window.prompt("Copie o endereço do catálogo:", url);
    }
}

// ======================================
// DASHBOARD E LOJAS
// ======================================


let userStores = [];

async function loadDashboard() {
    try {
        const userData = await apiRequest("/api/auth/me");

        const userName = document.getElementById("userName");
        if (userName) userName.textContent = userData.user.name;

        const storeData = await apiRequest("/api/stores");
        const stores = storeData.stores || [];

        userStores = stores;

        const totalStores = document.getElementById("totalStores");
        if (totalStores) totalStores.textContent = stores.length;

        const storesList = document.getElementById("storesList");

        if (!storesList) return;

        storesList.innerHTML = "";

        if (stores.length === 0) {
            storesList.innerHTML = `
                <div class="stores-empty">
                    <div class="stores-empty-icon">🏪</div>
                    <h3>Nenhuma loja cadastrada</h3>
                    <p>Comece criando sua primeira loja no CatalogPro.</p>
                    <button id="emptyCreateStoreBtn">
                        Criar minha primeira loja
                    </button>
                </div>
            `;

            document.getElementById("emptyCreateStoreBtn")
                ?.addEventListener("click", createStore);
        }

        let totalProducts = 0;

        for (const store of stores) {
            const productData = await apiRequest(`/api/products/${store.id}`);
            const products = productData.products || [];

            totalProducts += products.length;

            const storeCard = document.createElement("article");
            storeCard.className = "card store-card";

            // CABEÇALHO
            const top = document.createElement("div");
            top.className = "store-card-top";

            const identity = document.createElement("div");
            identity.className = "store-card-identity";

            const icon = document.createElement("div");
            icon.className = "store-icon";
            icon.textContent = "🏪";

            const identityText = document.createElement("div");

            const eyebrow = document.createElement("span");
            eyebrow.className = "store-card-eyebrow";
            eyebrow.textContent = "CATALOGPRO STORE";

            const status = document.createElement("span");
            status.className = "store-status";
            status.innerHTML = '<span class="store-status-dot"></span> Cadastrada';

            identityText.append(eyebrow, status);
            identity.append(icon, identityText);

            top.appendChild(identity);

            // NOME E DESCRIÇÃO
            const title = document.createElement("h3");
            title.className = "store-card-title";
            title.textContent = store.name;

            const description = document.createElement("p");
            description.className = "store-card-description";
            description.textContent = "Sua loja está cadastrada no CatalogPro.";

            // ESTATÍSTICAS
            const divider = document.createElement("div");
            divider.className = "store-card-divider";

            const stats = document.createElement("div");
            stats.className = "store-card-stats";

            const productStat = document.createElement("div");
            productStat.className = "store-stat store-product-stat";

            const productIcon = document.createElement("span");
            productIcon.className = "store-stat-icon";
            productIcon.textContent = "📦";

            const productInfo = document.createElement("div");

            const productNumber = document.createElement("strong");
            productNumber.textContent = products.length;

            const productLabel = document.createElement("span");
            productLabel.textContent = "Produtos cadastrados";

            productInfo.append(productNumber, productLabel);
            productStat.append(productIcon, productInfo);

            // ENDEREÇO PÚBLICO
            const slugStat = document.createElement("div");
            slugStat.className = "store-stat store-slug";

            const slugLabel = document.createElement("span");
            slugLabel.textContent = "IDENTIFICADOR DA LOJA";

            const slugValue = document.createElement("strong");
            slugValue.textContent = store.slug || "Não disponível";

            slugStat.append(slugLabel, slugValue);

            stats.append(productStat, slugStat);

            // BOTÕES
            const actions = document.createElement("div");
            actions.className = "store-card-actions";

            const manageButton = document.createElement("button");
            manageButton.type = "button";
            manageButton.className = "store-manage-button";
            manageButton.innerHTML = '<span>⚙</span> Gerenciar loja';

            manageButton.addEventListener("click", () => {
                openManageStoreModal(store);
            });

            const copyButton = document.createElement("button");
            copyButton.type = "button";
            copyButton.className = "store-copy-button";
            copyButton.innerHTML = '<span>↗</span> Copiar catálogo';

            copyButton.addEventListener("click", event => {
                event.stopPropagation();
                copyStoreLink(store.slug, copyButton);
            });

            actions.append(manageButton, copyButton);

            storeCard.append(
                top,
                title,
                description,
                divider,
                stats,
                actions
            );

            storesList.appendChild(storeCard);
        }

        const totalProductsElement = document.getElementById("totalProducts");

        if (totalProductsElement) {
            totalProductsElement.textContent = totalProducts;
        }

    } catch (error) {
        console.error(error);
        alert(error.message || "Erro ao carregar dashboard.");
    }
}

// ======================================
// GERENCIAR LOJA
// ======================================

function openManageStoreModal(store) {
    const modal = document.getElementById("manageStoreModal");
    const idInput = document.getElementById("manageStoreId");
    const nameInput = document.getElementById("manageStoreName");
    const slugElement = document.getElementById("manageStoreSlug");
    const message = document.getElementById("manageStoreMessage");

    if (!modal || !idInput || !nameInput || !slugElement) {
        alert("Não foi possível abrir o gerenciamento da loja.");
        return;
    }

    idInput.value = store.id;
    nameInput.value = store.name;
    slugElement.textContent = store.slug;
    message.textContent = "";

    modal.hidden = false;
}

function closeManageStoreModal() {
    const modal = document.getElementById("manageStoreModal");

    if (modal) {
        modal.hidden = true;
    }
}

// Fechar modal
document.getElementById("closeManageStoreModal")
    ?.addEventListener("click", closeManageStoreModal);

// Fechar clicando fora
document.getElementById("manageStoreModal")
    ?.addEventListener("click", event => {
        if (event.target.id === "manageStoreModal") {
            closeManageStoreModal();
        }
    });

// Salvar alterações
document.getElementById("manageStoreForm")
    ?.addEventListener("submit", async event => {
        event.preventDefault();

        const id = document.getElementById("manageStoreId").value;
        const name = document.getElementById("manageStoreName").value.trim();
        const message = document.getElementById("manageStoreMessage");
        const button = document.getElementById("saveStoreBtn");

        if (name.length < 2) {
            message.textContent = "O nome precisa ter pelo menos 2 caracteres.";
            return;
        }

        button.disabled = true;
        button.textContent = "Salvando...";

        try {
            const result = await apiRequest(`/api/stores/${encodeURIComponent(id)}`, {
                method: "PUT",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({ name })
            });

            message.textContent = "Loja atualizada com sucesso!";

            await loadDashboard();

            setTimeout(() => {
                closeManageStoreModal();
            }, 700);

        } catch (error) {
            message.textContent = error.message || "Erro ao atualizar loja.";
        } finally {
            button.disabled = false;
            button.textContent = "Salvar alterações";
        }
    });


// ======================================
// EXCLUIR LOJA
// ======================================

const deleteStoreButton = document.getElementById("deleteStoreBtn");

deleteStoreButton?.addEventListener("click", async () => {
    const id = document.getElementById("manageStoreId")?.value;
    const message = document.getElementById("manageStoreMessage");
    const button = deleteStoreButton;

    if (!id) {
        if (message) {
            message.textContent = "Loja não encontrada.";
        }
        return;
    }

    const confirmed = confirm(
        "Tem certeza que deseja excluir esta loja? Esta ação não poderá ser desfeita."
    );

    if (!confirmed) return;

    try {
        button.disabled = true;
        button.textContent = "Excluindo...";

        if (message) {
            message.textContent = "Excluindo loja...";
        }

        const result = await apiRequest(
            `/api/stores/${encodeURIComponent(id)}`,
            {
                method: "DELETE"
            }
        );

        if (message) {
            message.textContent =
                result.message || "Loja excluída com sucesso!";
        }

        await loadDashboard();

        if (typeof loadProductStores === "function") {
            await loadProductStores();
        }

        if (typeof loadBotStores === "function") {
            await loadBotStores();
        }

        setTimeout(() => {
            closeManageStoreModal();
        }, 700);

    } catch (error) {
        console.error("Erro ao excluir loja:", error);

        if (message) {
            message.textContent =
                error.message || "Não foi possível excluir a loja.";
        }

    } finally {
        button.disabled = false;
        button.textContent = "Excluir loja";
    }
});

// ======================================
// CRIAR LOJA
// ======================================

async function createStore() {
    const name = prompt("Digite o nome da sua nova loja:");

    if (!name || name.trim().length < 2) return;

    try {
        await apiRequest("/api/stores", {
            method: "POST",
            body: JSON.stringify({ name: name.trim() })
        });

        await loadDashboard();
        await loadProductStores();
        await loadBotStores();

        alert("Loja criada com sucesso!");

    } catch (error) {
        alert(error.message);
    }
}

document.getElementById("newStoreBtn")
    ?.addEventListener("click", createStore);

// ======================================
// PRODUTOS - ELEMENTOS
// ======================================

const productStoreSelect = document.getElementById("productStoreSelect");
const productsList = document.getElementById("productsList");
const productModal = document.getElementById("productModal");
const productForm = document.getElementById("productForm");
const productSearch = document.getElementById("productSearch");
const productStatusFilter = document.getElementById("productStatusFilter");

let selectedStoreId = "";
let currentProducts = [];

// ======================================
// CARREGAR LOJAS NO SELETOR DE PRODUTOS
// ======================================

async function loadProductStores() {
    if (!productStoreSelect) return;

    try {
        const data = await apiRequest("/api/stores");
        userStores = data.stores || [];

        productStoreSelect.innerHTML = "";

        if (userStores.length === 0) {
            productStoreSelect.innerHTML =
                '<option value="">Nenhuma loja cadastrada</option>';

            selectedStoreId = "";

            renderProductsEmpty(
                "Crie uma loja primeiro",
                "Depois você poderá cadastrar seus produtos."
            );

            updateProductStats([]);
            return;
        }

        userStores.forEach(store => {
            const option = document.createElement("option");
            option.value = store.id;
            option.textContent = store.name;
            productStoreSelect.appendChild(option);
        });

        if (!userStores.some(store => store.id === selectedStoreId)) {
            selectedStoreId = userStores[0].id;
        }

        productStoreSelect.value = selectedStoreId;

        await loadProducts();

    } catch (error) {
        console.error("Erro ao carregar lojas:", error);
        renderProductsEmpty("Erro ao carregar lojas", error.message);
    }
}

// ======================================
// CARREGAR PRODUTOS
// ======================================

async function loadProducts() {
    if (!selectedStoreId || !productsList) return;

    productsList.innerHTML = `
        <div class="products-empty">
            <div class="products-empty-icon">⏳</div>
            <h3>Carregando produtos...</h3>
        </div>
    `;

    try {
        const data = await apiRequest(`/api/products/${selectedStoreId}`);

        currentProducts = data.products || [];

        updateProductStats(currentProducts);
        renderProducts();

    } catch (error) {
        console.error("Erro ao carregar produtos:", error);
        renderProductsEmpty("Não foi possível carregar os produtos", error.message);
    }
}

// ======================================
// INDICADORES
// ======================================

function updateProductStats(products) {
    const total = products.length;
    const active = products.filter(product => product.active === true).length;
    const inactive = total - active;

    const totalElement = document.getElementById("productsTotalCount");
    const activeElement = document.getElementById("productsActiveCount");
    const inactiveElement = document.getElementById("productsInactiveCount");

    if (totalElement) totalElement.textContent = total;
    if (activeElement) activeElement.textContent = active;
    if (inactiveElement) inactiveElement.textContent = inactive;
}

// ======================================
// LISTA VAZIA
// ======================================

function renderProductsEmpty(title, description) {
    if (!productsList) return;

    productsList.innerHTML = `
        <div class="products-empty">
            <div class="products-empty-icon">📦</div>
            <h3>${escapeHTML(title)}</h3>
            <p>${escapeHTML(description)}</p>
        </div>
    `;
}

// ======================================
// PROTEÇÃO DE TEXTO HTML
// ======================================

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[character]);
}

// ======================================
// FORMATAR PREÇO
// ======================================

function formatPrice(price) {
    return Number(price).toLocaleString("pt-BR", {
        style: "currency",
        currency: "BRL"
    });
}

// ======================================
// RENDERIZAR PRODUTOS
// ======================================


function renderProducts() {
    if (!productsList) return;

    const search = (productSearch?.value || "").toLowerCase().trim();
    const filter = productStatusFilter?.value || "all";

    let products = [...currentProducts];

    if (search) {
        products = products.filter(product =>
            product.name.toLowerCase().includes(search)
        );
    }

    if (filter === "active") {
        products = products.filter(product => product.active === true);
    }

    if (filter === "inactive") {
        products = products.filter(product => product.active === false);
    }

    productsList.innerHTML = "";

    if (products.length === 0) {
        renderProductsEmpty(
            currentProducts.length === 0
                ? "Nenhum produto cadastrado"
                : "Nenhum resultado encontrado",
            currentProducts.length === 0
                ? "Clique em Novo produto para cadastrar seu primeiro item."
                : "Tente pesquisar outro nome ou alterar o filtro."
        );
        return;
    }

    products.forEach(product => {
        const card = document.createElement("article");
        card.className = "product-card";

        const body = document.createElement("div");
        body.className = "product-card-body";

        const top = document.createElement("div");
        top.className = "product-card-top";

        const status = document.createElement("span");
        status.className = `product-status ${product.active ? "active" : "inactive"}`;
        status.textContent = product.active ? "ATIVO" : "INATIVO";

        top.appendChild(status);

        const title = document.createElement("h3");
        title.textContent = product.name;

        const description = document.createElement("p");
        description.className = "product-card-description";
        description.textContent =
            product.description || "Sem descrição cadastrada.";

        const price = document.createElement("div");
        price.className = "product-card-price";
        price.textContent = formatPrice(product.price);

        const stock = document.createElement("p");
        stock.className = "product-card-stock";
        stock.textContent = `Estoque: ${product.stock ?? 0}`;

        const actions = document.createElement("div");
        actions.className = "product-card-actions";

        const editButton = document.createElement("button");
        editButton.type = "button";
        editButton.textContent = "Editar";

        editButton.addEventListener("click", () => {
            openProductModal(product);
        });

        const statusButton = document.createElement("button");
        statusButton.type = "button";
        statusButton.textContent = product.active ? "Desativar" : "Ativar";

        statusButton.addEventListener("click", () => {
            toggleProductStatus(product);
        });

        const deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.textContent = "Excluir";

        deleteButton.addEventListener("click", () => {
            deleteProduct(product);
        });

        actions.append(editButton, statusButton, deleteButton);

        body.append(top, title, description, price, stock, actions);

        card.appendChild(body);
        productsList.appendChild(card);
    });
}

// ======================================
// ABRIR MODAL
// ======================================

function openProductModal(product = null) {
    if (!selectedStoreId) {
        alert("Cadastre ou selecione uma loja primeiro.");
        return;
    }

    if (!productForm || !productModal) return;

    productForm.reset();

    document.getElementById("productId").value = "";
    document.getElementById("productModalTitle").textContent =
        product ? "Editar produto" : "Novo produto";

    document.getElementById("productNameInput").value = product?.name || "";
    document.getElementById("productPriceInput").value = product?.price ?? "";
    document.getElementById("productDescriptionInput").value = product?.description || "";
    document.getElementById("productStockInput").value = product?.stock ?? 0;
    document.getElementById("productDownloadInput").value = product?.download_url || "";

    document.getElementById("productId").value = product?.id || "";

    const message = document.getElementById("productFormMessage");
    if (message) message.textContent = "";

    productModal.hidden = false;
}

// ======================================
// FECHAR MODAL
// ======================================

function closeProductModal() {
    if (!productModal || !productForm) return;

    productModal.hidden = true;
    productForm.reset();
}

document.getElementById("newProductBtn")
    ?.addEventListener("click", () => openProductModal());

document.getElementById("closeProductModal")
    ?.addEventListener("click", closeProductModal);

document.getElementById("cancelProductBtn")
    ?.addEventListener("click", closeProductModal);

// ======================================
// SALVAR PRODUTO
// ======================================

productForm?.addEventListener("submit", async event => {
    event.preventDefault();

    const message = document.getElementById("productFormMessage");
    const saveButton = document.getElementById("saveProductBtn");

    const productId = document.getElementById("productId").value;

    const existingProduct = currentProducts.find(product => product.id === productId);

    const name = document.getElementById("productNameInput").value.trim();
    const description = document.getElementById("productDescriptionInput").value.trim();
    const price = Number(document.getElementById("productPriceInput").value);
    const stock = Number(document.getElementById("productStockInput").value || 0);
    const download_url = document.getElementById("productDownloadInput").value.trim();

    if (name.length < 2) {
        message.textContent = "O nome precisa ter pelo menos 2 caracteres.";
        return;
    }

    if (!Number.isFinite(price) || price < 0) {
        message.textContent = "Informe um preço válido.";
        return;
    }

    if (!Number.isInteger(stock) || stock < 0) {
        message.textContent = "Informe um estoque válido.";
        return;
    }

    const payload = {
        name,
        description,
        price,
        stock,
        download_url,
        active: existingProduct ? existingProduct.active : true
    };

    saveButton.disabled = true;
    saveButton.textContent = "Salvando...";
    message.textContent = "";

    try {
        if (productId) {
            await apiRequest(`/api/products/${selectedStoreId}/${productId}`, {
                method: "PUT",
                body: JSON.stringify(payload)
            });
        } else {
            await apiRequest(`/api/products/${selectedStoreId}`, {
                method: "POST",
                body: JSON.stringify(payload)
            });
        }

        closeProductModal();
        await loadProducts();
        await loadDashboard();

    } catch (error) {
        message.textContent = error.message;
    } finally {
        saveButton.disabled = false;
        saveButton.textContent = "Salvar produto";
    }
});

// ======================================
// ATIVAR / DESATIVAR
// ======================================

async function toggleProductStatus(product) {
    const newStatus = !product.active;

    const confirmed = confirm(
        `Deseja ${newStatus ? "ativar" : "desativar"} o produto "${product.name}"?`
    );

    if (!confirmed) return;

    try {
        await apiRequest(`/api/products/${selectedStoreId}/${product.id}`, {
            method: "PUT",
            body: JSON.stringify({
                name: product.name,
                description: product.description || "",
                price: Number(product.price),
                download_url: product.download_url || null,
                stock: Number(product.stock || 0),
                active: newStatus
            })
        });

        await loadProducts();

    } catch (error) {
        alert(error.message);
    }
}

// ======================================
// EXCLUIR PRODUTO
// ======================================

async function deleteProduct(product) {
    const confirmed = confirm(
        `Tem certeza que deseja excluir "${product.name}"? Essa ação não poderá ser desfeita.`
    );

    if (!confirmed) return;

    try {
        await apiRequest(`/api/products/${selectedStoreId}/${product.id}`, {
            method: "DELETE"
        });

        await loadProducts();
        await loadDashboard();

    } catch (error) {
        alert(error.message);
    }
}

// ======================================
// PESQUISA E FILTROS
// ======================================

productSearch?.addEventListener("input", renderProducts);
productStatusFilter?.addEventListener("change", renderProducts);

productStoreSelect?.addEventListener("change", async () => {
    selectedStoreId = productStoreSelect.value;
    await loadProducts();
});

// ======================================
// LOJAS DA PÁGINA DO BOT
// ======================================


let selectedBotStoreId = "";

// ======================================
// RETORNO DO MERCADO PAGO
// ======================================

const mpReturnParams = new URLSearchParams(window.location.search);
const mpReturnStatus = mpReturnParams.get("mp");
const mpReturnedStoreId = mpReturnParams.get("storeId");

if (mpReturnStatus === "connected" && mpReturnedStoreId) {
    selectedBotStoreId = mpReturnedStoreId;
}

// ======================================
// CARREGAR LOJAS
// ======================================

async function loadBotStores() {
    const botStoreSelect = document.getElementById("botStoreSelect");

    if (!botStoreSelect) return;

    try {
        botStoreSelect.innerHTML =
            '<option value="">Carregando lojas...</option>';

        const data = await apiRequest("/api/stores");
        const stores = data.stores || [];

        botStoreSelect.innerHTML = "";

        if (stores.length === 0) {
            botStoreSelect.innerHTML =
                '<option value="">Nenhuma loja cadastrada</option>';

            selectedBotStoreId = "";
            return;
        }

        stores.forEach(store => {
            const option = document.createElement("option");
            option.value = store.id;
            option.textContent = store.name;
            botStoreSelect.appendChild(option);
        });

        if (!stores.some(store => String(store.id) === String(selectedBotStoreId))) {
            selectedBotStoreId = stores[0].id;
        }

        botStoreSelect.value = selectedBotStoreId;

        // Mercado Pago
        await checkMercadoPagoStatus();

        if (
            mpReturnStatus === "cancelled" &&
            mercadoPagoConnectionStatus
        ) {
            mercadoPagoConnectionStatus.textContent =
                "Conexão cancelada.";
        }

        if (
            ["error", "invalid", "unauthorized"].includes(mpReturnStatus) &&
            mercadoPagoConnectionStatus
        ) {
            mercadoPagoConnectionStatus.textContent =
                "Não foi possível concluir a conexão. Tente novamente.";
        }

        // Discord
        await loadDiscordConnectionStatus();

    } catch (error) {
        console.error("Erro ao carregar lojas do bot:", error);

        botStoreSelect.innerHTML =
            '<option value="">Erro ao carregar lojas</option>';
    }
}

// ======================================
// RETORNO DA AUTORIZAÇÃO DISCORD
// ======================================

async function handleDiscordReturn() {
    const params = new URLSearchParams(window.location.search);

    if (params.get("discord") !== "authorized") return;

    const session = params.get("session");

    if (!session) {
        alert("Sessão do Discord não encontrada.");
        return;
    }

    try {
        const data = await apiRequest(
            `/api/discord/guilds?session=${encodeURIComponent(session)}`
        );

        const guilds = data.guilds || [];

        if (!guilds.length) {
            alert("Nenhum servidor com permissão de gerenciamento foi encontrado.");
            return;
        }

        const guildList = guilds
            .map((guild, index) =>
                `${index + 1}. ${guild.name}`
            )
            .join("\n");

        const choice = prompt(
            "Digite o número do servidor Discord que deseja conectar:\n\n" +
            guildList
        );

        if (choice === null) return;

        const selectedIndex = Number(choice) - 1;

        if (
            !Number.isInteger(selectedIndex) ||
            selectedIndex < 0 ||
            selectedIndex >= guilds.length
        ) {
            alert("Número de servidor inválido.");
            return;
        }

        const selectedGuild = guilds[selectedIndex];

        const result = await apiRequest("/api/discord/select", {
            method: "POST",
            body: JSON.stringify({
                session,
                guildId: selectedGuild.id
            })
        });

        alert(result.message || "Servidor conectado com sucesso!");

        window.history.replaceState(
            {},
            document.title,
            window.location.pathname
        );

        await loadDiscordConnectionStatus();

    } catch (error) {
        console.error("Erro ao selecionar servidor Discord:", error);

        alert(
            error.message ||
            "Não foi possível conectar o servidor Discord."
        );
    }
}

// ======================================
// CONSULTAR STATUS DO DISCORD
// ======================================

async function loadDiscordConnectionStatus() {
    const status = document.getElementById("discordConnectionStatus");

    if (!status || !selectedBotStoreId) return;

    try {
        const data = await apiRequest("/api/stores");

        const store = (data.stores || []).find(
            item => item.id === selectedBotStoreId
        );

        if (store && store.discord_guild_id) {
            status.textContent =
                `Conectado ao servidor (${store.discord_guild_id})`;

            status.style.color = "#43d69b";
        } else {
            status.textContent = "Não conectado";
            status.style.color = "#f0b429";
        }

    } catch (error) {
        console.error("Erro ao consultar conexão Discord:", error);
    }
}

// ======================================
// TROCAR LOJA SELECIONADA
// ======================================

document.getElementById("botStoreSelect")?.addEventListener(
    "change",
    async (event) => {
        selectedBotStoreId = event.target.value;

        await loadBotSettings();
        await checkMercadoPagoStatus();
        await loadDiscordConnectionStatus();
    }
);

// ======================================
// CONFIGURAÇÕES DO BOT
// ======================================

const botStoreSelect = document.getElementById("botStoreSelect");

botStoreSelect?.addEventListener("change", async event => {
    selectedBotStoreId = event.target.value;

    await checkMercadoPagoStatus();
});

botStoreSelect?.addEventListener("change", async event => {
    selectedBotStoreId = event.target.value;

    await loadBotSettings();
    await checkMercadoPagoStatus();
});

// ======================================
// DISCORD - CONECTAR
// ======================================


const discordConnectModal = document.getElementById("discordConnectModal");
const discordConnectForm = document.getElementById("discordConnectForm");
const discordGuildIdInput = document.getElementById("discordGuildIdInput");
const discordModalMessage = document.getElementById("discordModalMessage");
const confirmDiscordConnect = document.getElementById("confirmDiscordConnect");

function openDiscordModal() {
    if (!selectedBotStoreId) {
        const status = document.getElementById("discordConnectionStatus");
        if (status) status.textContent = "Selecione uma loja primeiro.";
        return;
    }

    discordGuildIdInput.value = "";
    discordModalMessage.textContent = "";
    discordConnectModal.hidden = false;

    setTimeout(() => discordGuildIdInput.focus(), 100);
}

function closeDiscordModal() {
    discordConnectModal.hidden = true;
    discordConnectForm.reset();
    discordModalMessage.textContent = "";
}

document.getElementById("connectDiscordBtn")?.addEventListener(
    "click",
    openDiscordModal
);

document.getElementById("closeDiscordModal")?.addEventListener(
    "click",
    closeDiscordModal
);

document.getElementById("cancelDiscordModal")?.addEventListener(
    "click",
    closeDiscordModal
);

discordConnectModal?.addEventListener("click", event => {
    if (event.target === discordConnectModal) {
        closeDiscordModal();
    }
});

discordConnectForm?.addEventListener("submit", async event => {
    event.preventDefault();

    const status = document.getElementById("discordConnectionStatus");
    const cleanGuildId = discordGuildIdInput.value.trim();

    if (!selectedBotStoreId) {
        discordModalMessage.textContent = "Selecione uma loja primeiro.";
        return;
    }

    if (!/^\d{17,20}$/.test(cleanGuildId)) {
        discordModalMessage.textContent = "ID do servidor inválido.";
        return;
    }

    try {
        confirmDiscordConnect.disabled = true;
        confirmDiscordConnect.textContent = "Conectando...";

        discordModalMessage.textContent = "Verificando conexão...";

        const result = await apiRequest("/api/discord/connect", {
            method: "POST",
            body: JSON.stringify({
                storeId: selectedBotStoreId,
                guildId: cleanGuildId
            })
        });

        if (status) {
            status.textContent =
                result.message || "Discord conectado com sucesso!";
        }

        closeDiscordModal();

        await loadDiscordConnectionStatus();

    } catch (error) {
        console.error("Erro ao conectar Discord:", error);

        discordModalMessage.textContent =
            error.message || "Erro ao conectar Discord.";

    } finally {
        confirmDiscordConnect.disabled = false;
        confirmDiscordConnect.textContent = "Conectar servidor";
    }
});

// ======================================
// DISCORD - MODAL DE SELEÇÃO DE SERVIDOR
// ======================================

function closeDiscordGuildModal() {
    const modal = document.getElementById("discordGuildModal");

    if (modal) {
        modal.remove();
    }

    document.removeEventListener("keydown", handleDiscordModalKeydown);
}

function handleDiscordModalKeydown(event) {
    if (event.key === "Escape") {
        closeDiscordGuildModal();

        const status = document.getElementById("discordConnectionStatus");
        if (status) status.textContent = "Seleção cancelada.";
    }
}


function showDiscordGuildModal(guilds, session, status) {
    closeDiscordGuildModal();

    let selectedGuild = null;
    let isConnecting = false;

    const overlay = document.createElement("div");
    overlay.id = "discordGuildModal";
    overlay.className = "discord-modal-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "discordModalTitle");

    const modal = document.createElement("div");
    modal.className = "discord-modal";

    // Cabeçalho
    const header = document.createElement("div");
    header.className = "discord-modal-header";

    const headerInfo = document.createElement("div");
    headerInfo.className = "discord-modal-heading";

    const eyebrow = document.createElement("span");
    eyebrow.className = "discord-modal-eyebrow";
    eyebrow.textContent = "INTEGRAÇÃO CATALOGPRO";

    const title = document.createElement("h2");
    title.id = "discordModalTitle";
    title.textContent = "Conectar servidor do Discord";

    const subtitle = document.createElement("p");
    subtitle.textContent =
        "Escolha o servidor onde deseja conectar seu bot CatalogPro.";

    headerInfo.append(eyebrow, title, subtitle);

    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "discord-modal-close";
    closeButton.textContent = "×";
    closeButton.setAttribute("aria-label", "Fechar");

    closeButton.addEventListener("click", () => {
        if (isConnecting) return;

        closeDiscordGuildModal();

        if (status) status.textContent = "Seleção cancelada.";
    });

    header.append(headerInfo, closeButton);

    // Informação
    const info = document.createElement("div");
    info.className = "discord-modal-info";

    const infoIcon = document.createElement("span");
    infoIcon.textContent = "ⓘ";

    const infoText = document.createElement("p");
    infoText.textContent =
        "Selecione um dos servidores que você administra. Você poderá conectar outros servidores depois.";

    info.append(infoIcon, infoText);

    // Lista de servidores
    const listHeading = document.createElement("div");
    listHeading.className = "discord-list-heading";

    const listTitle = document.createElement("strong");
    listTitle.textContent = "Seus servidores";

    const listCount = document.createElement("span");
    listCount.textContent = `${guilds.length} SERVIDOR(ES)`;

    listHeading.append(listTitle, listCount);

    const guildList = document.createElement("div");
    guildList.className = "discord-guild-list";

    // Mensagem de seleção
    const selectionMessage = document.createElement("p");
    selectionMessage.className = "discord-selection-message";
    selectionMessage.textContent = "Selecione um servidor para continuar.";

    // Botões
    const footer = document.createElement("div");
    footer.className = "discord-modal-footer";

    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.className = "discord-cancel-button";
    cancelButton.textContent = "Cancelar";

    const connectButton = document.createElement("button");
    connectButton.type = "button";
    connectButton.className = "discord-connect-button";
    connectButton.disabled = true;

    const connectText = document.createElement("span");
    connectText.textContent = "Conectar servidor";

    const connectArrow = document.createElement("span");
    connectArrow.textContent = "→";

    connectButton.append(connectText, connectArrow);

    function cancelSelection() {
        if (isConnecting) return;

        closeDiscordGuildModal();

        if (status) status.textContent = "Seleção cancelada.";
    }

    cancelButton.addEventListener("click", cancelSelection);

    // Servidores
    guilds.forEach(guild => {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "discord-guild-card";
        card.setAttribute("aria-pressed", "false");

        const avatar = document.createElement("div");
        avatar.className = "discord-guild-avatar";

        const initial = document.createElement("span");
        initial.textContent = (guild.name || "?").charAt(0).toUpperCase();

        if (guild.icon) {
            const image = document.createElement("img");

            image.src =
                `https://cdn.discordapp.com/icons/${encodeURIComponent(guild.id)}/${encodeURIComponent(guild.icon)}.png?size=128`;

            image.alt = "";

            image.onerror = () => image.remove();

            avatar.appendChild(image);
        }

        avatar.appendChild(initial);

        const details = document.createElement("div");
        details.className = "discord-guild-details";

        const name = document.createElement("strong");
        name.textContent = guild.name || "Servidor sem nome";

        const description = document.createElement("span");
        description.textContent = "Servidor do Discord";

        details.append(name, description);

        const check = document.createElement("span");
        check.className = "discord-guild-check";
        check.textContent = "✓";

        card.append(avatar, details, check);

        card.addEventListener("click", () => {
            if (isConnecting) return;

            selectedGuild = guild;

            guildList.querySelectorAll(".discord-guild-card").forEach(item => {
                item.classList.remove("selected");
                item.setAttribute("aria-pressed", "false");
            });

            card.classList.add("selected");
            card.setAttribute("aria-pressed", "true");

            connectButton.disabled = false;

            selectionMessage.textContent =
                `Servidor selecionado: ${guild.name}`;
        });

        guildList.appendChild(card);
    });

    connectButton.addEventListener("click", async () => {
        if (!selectedGuild || isConnecting) return;

        isConnecting = true;

        connectButton.disabled = true;
        cancelButton.disabled = true;
        closeButton.disabled = true;

        connectText.textContent = "Conectando...";
        connectArrow.textContent = "";

        connectButton.classList.add("loading");

        selectionMessage.textContent =
            `Conectando ao servidor ${selectedGuild.name}...`;

        try {
            const result = await apiRequest("/api/discord/select", {
                method: "POST",
                body: JSON.stringify({
                    session,
                    guildId: selectedGuild.id
                })
            });

            closeDiscordGuildModal();

            if (status) {
                status.textContent =
                    result.message || "Servidor conectado com sucesso!";

                status.style.color = "#43d69b";
            }

        } catch (error) {
            console.error("Erro ao conectar servidor:", error);

            isConnecting = false;

            connectButton.disabled = false;
            cancelButton.disabled = false;
            closeButton.disabled = false;

            connectText.textContent = "Tentar novamente";
            connectArrow.textContent = "→";

            connectButton.classList.remove("loading");

            selectionMessage.textContent =
                error.message || "Não foi possível conectar o servidor.";

            selectionMessage.classList.add("error");
        }
    });

    footer.append(cancelButton, connectButton);

    modal.append(
        header,
        info,
        listHeading,
        guildList,
        selectionMessage,
        footer
    );

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    document.addEventListener("keydown", handleDiscordModalKeydown);
}

// ======================================
// DISCORD - RETORNO DA AUTORIZAÇÃO
// ======================================

async function handleDiscordCallback() {
    const params = new URLSearchParams(window.location.search);
    const discordStatus = params.get("discord");
    const session = params.get("session");

    if (!discordStatus) return;

    const status = document.getElementById("discordConnectionStatus");

    // Remove os dados da autorização da barra de endereço
    window.history.replaceState(
        {},
        document.title,
        window.location.pathname
    );

    if (discordStatus !== "authorized" || !session) {
        if (status) {
            status.textContent =
                "Não foi possível autorizar o Discord. Tente novamente.";
        }
        return;
    }

    try {
        if (status) {
            status.textContent = "Carregando servidores do Discord...";
            status.style.color = "";
        }

        const data = await apiRequest(
            `/api/discord/guilds?session=${encodeURIComponent(session)}`
        );

        const guilds = data.guilds || [];

        if (guilds.length === 0) {
            if (status) {
                status.textContent =
                    "Nenhum servidor com permissão de gerenciamento foi encontrado.";
            }
            return;
        }

        // Abre automaticamente a aba Bot
        const botLink = document.querySelector('.sidebar nav a[data-page="bot"]');

        if (botLink) {
            botLink.click();
        }

        // Volta ao topo da página
        window.scrollTo({
            top: 0,
            behavior: "instant"
        });

        // Mostra a seleção de servidor
        showDiscordGuildModal(guilds, session, status);

        if (status) {
            status.textContent = "Escolha o servidor que deseja conectar.";
        }

    } catch (error) {
        console.error("Erro ao carregar servidores Discord:", error);

        if (status) {
            status.textContent =
                error.message || "Erro ao carregar servidores.";
        }
    }
}

handleDiscordCallback();


// ======================================
// NAVEGAÇÃO
// ======================================

const menuLinks = document.querySelectorAll(".sidebar nav a");

const pages = {
    dashboard: document.getElementById("dashboardPage"),
    stores: document.getElementById("storesPage"),
    products: document.getElementById("productsPage"),
    reports: document.getElementById("reportsPage"),
    bot: document.getElementById("botPage"),
    admin: document.getElementById("adminPage"),
    settings: document.getElementById("settingsPage")
};

menuLinks.forEach(link => {
    link.addEventListener("click", async event => {
        event.preventDefault();

        const pageName = link.dataset.page;

        if (!pages[pageName]) return;

        Object.values(pages).forEach(page => {
            if (page) page.hidden = true;
        });

        pages[pageName].hidden = false;

        menuLinks.forEach(item => item.classList.remove("active"));
        link.classList.add("active");

        if (pageName === "products") {
            await loadProductStores();
        }

        if (pageName === "bot") {
            await loadBotStores();
        }

        if (pageName === "reports") {
            await loadReportStores();
        }

        if (pageName === "admin") {
            await loadAdminData();
        }
        if (pageName === "settings") {
            await loadProfile();
        }
    });
});

// ======================================
// RETORNO DO DISCORD OAUTH
// ======================================

(async function initializeDiscordReturn() {
    const params = new URLSearchParams(window.location.search);

    if (params.get("discord") !== "authorized") return;

    // Abrir automaticamente a página do bot
    Object.values(pages).forEach(page => {
        if (page) page.hidden = true;
    });

    if (pages.bot) {
        pages.bot.hidden = false;
    }

    menuLinks.forEach(link => {
        link.classList.toggle("active", link.dataset.page === "bot");
    });

    try {
        await loadBotStores();
        await handleDiscordReturn();
    } catch (error) {
        console.error("Erro ao inicializar conexão Discord:", error);
    }
})();

// ======================================
// SAIR DA CONTA
// ======================================

document.getElementById("logoutBtn")?.addEventListener("click", () => {
    localStorage.removeItem("catalogpro_token");
    window.location.href = "/login.html";
});


// ======================================
// ASSINATURA CATALOGPRO - PIX
// ======================================

function renderPixPayment(data) {
    const message = document.getElementById("subscriptionMessage");

    if (!message || !data.qr_code) {
        console.error("Dados do Pix incompletos.");
        return;
    }

    document.getElementById("pixPaymentBox")?.remove();

    const box = document.createElement("div");
    box.id = "pixPaymentBox";

    box.style.cssText = `
        margin-top: 20px;
        padding: 22px;
        background: #151c2a;
        border: 1px solid #35415b;
        border-radius: 14px;
        color: white;
    `;

    const planNames = {
        basico: "Básico",
        popular: "Popular",
        pro: "Pro"
    };

    const planName = planNames[data.plan] || data.plan || "CatalogPro";

    const amount = Number(
        data.amount ?? data.price ?? data.transaction_amount
    );

    const formattedPrice = Number.isFinite(amount)
        ? amount.toLocaleString("pt-BR", {
            style: "currency",
            currency: "BRL"
        })
        : "Consulte o valor";

    const title = document.createElement("h3");
    title.textContent = "Pagamento via Pix";

    const plan = document.createElement("p");
    plan.textContent = `Plano: ${planName}`;

    const price = document.createElement("h2");
    price.textContent = formattedPrice;
    price.style.color = "#a58aff";

    const description = document.createElement("p");
    description.textContent =
        data.purpose === "upgrade"
            ? "Pagamento proporcional para atualizar seu plano."
            : "Escaneie o QR Code ou copie o código Pix.";

    box.append(title, plan, price, description);

    if (data.qr_code_base64) {
        const image = document.createElement("img");

        image.src = `data:image/png;base64,${data.qr_code_base64}`;
        image.alt = "QR Code Pix";

        image.style.cssText = `
            display: block;
            width: 220px;
            max-width: 100%;
            margin: 15px auto;
            padding: 10px;
            background: white;
            border-radius: 10px;
        `;

        box.appendChild(image);
    }

    const label = document.createElement("p");
    label.textContent = "Pix copia e cola:";

    const code = document.createElement("textarea");
    code.readOnly = true;
    code.value = data.qr_code;

    code.style.cssText = `
        width: 100%;
        min-height: 90px;
        padding: 12px;
        color: white;
        background: #0b101b;
        border: 1px solid #35415b;
        border-radius: 8px;
        resize: vertical;
        overflow-wrap: anywhere;
    `;

    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.textContent = "Copiar código Pix";

    copyButton.addEventListener("click", async () => {
        try {
            await navigator.clipboard.writeText(data.qr_code);
            copyButton.textContent = "Código copiado!";
        } catch {
            code.focus();
            code.select();

            const copied = document.execCommand("copy");

            copyButton.textContent = copied
                ? "Código copiado!"
                : "Selecione e copie o código.";
        }
    });

    box.append(label, code, copyButton);

    if (data.ticket_url) {
        const link = document.createElement("a");

        link.href = data.ticket_url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = "Abrir pagamento no Mercado Pago";

        link.style.cssText = `
            display: block;
            margin-top: 15px;
            color: #a58aff;
        `;

        box.appendChild(link);
    }

    message.textContent = "Pix gerado! Aguardando confirmação.";
    message.style.color = "#a58aff";

    message.insertAdjacentElement("afterend", box);
}

// ======================================
// CONSULTAR ASSINATURA
// ======================================

function updatePlanButtons(currentPlan, subscribed) {

    document.querySelectorAll(".plan-select-btn").forEach(button => {

        const plan = button.dataset.plan;
        const isCurrent = subscribed && plan === currentPlan;

        button.classList.toggle("is-current-plan", isCurrent);

        if (isCurrent) {
            button.innerHTML = '✓ Plano atual';
            button.disabled = true;
        } else {
            const names = {
                basico: "Básico",
                popular: "Popular",
                pro: "Pro"
            };

            button.innerHTML = `Escolher ${names[plan]} <span>→</span>`;
            button.disabled = false;
        }
    });
}


// ======================================
// CARREGAR ASSINATURA
// ======================================

async function loadSubscription() {

    const message = document.getElementById("subscriptionMessage");
    const statusCard = document.querySelector(".subscription-current-status");
    const statusLabel = document.getElementById("subscriptionStatusLabel");

    if (!message) return;

    try {

        const data = await apiRequest("/api/subscriptions/me");
        const subscription = data.subscription || {};

        const planNames = {
            basico: "Básico",
            popular: "Popular",
            pro: "Pro"
        };

        const currentPlan = planNames[subscription.plan] || subscription.plan;
        const scheduledPlan = planNames[subscription.scheduled_plan];

        if (data.subscribed) {

            statusCard?.classList.add("is-active");

            if (statusLabel) {
                statusLabel.textContent = "Assinatura ativa";
                statusLabel.style.color = "#36d399";
            }

            message.style.color = "#36d399";
            message.textContent = `Seu plano ${currentPlan} está ativo!`;

            if (subscription.expires_at) {
                const expiration = new Date(subscription.expires_at);

                message.textContent +=
                    ` Vencimento: ${expiration.toLocaleDateString("pt-BR")}.`;
            }

            if (scheduledPlan) {
                message.textContent +=
                    ` Próximo plano programado: ${scheduledPlan}.`;
            }

        } else {

            statusCard?.classList.remove("is-active");

            if (statusLabel) {
                statusLabel.textContent = "Aguardando assinatura";
                statusLabel.style.color = "#f5a623";
            }

            message.style.color = "";

            message.textContent = scheduledPlan
                ? `Sua assinatura expirou. Plano selecionado para renovação: ${scheduledPlan}.`
                : "Escolha um dos planos disponíveis para assinar o CatalogPro.";
        }

        updatePlanButtons(subscription.plan, data.subscribed);

    } catch (error) {

        console.error("Erro ao consultar assinatura:", error);
        message.textContent = "Não foi possível consultar sua assinatura.";

    }
}

// ======================================
// SINCRONIZAÇÃO DO PAGAMENTO
// ======================================

let subscriptionPollTimer = null;
let subscriptionSyncInProgress = false;

async function checkSubscriptionPayment() {

    if (subscriptionSyncInProgress) return;

    subscriptionSyncInProgress = true;

    try {

        const result = await apiRequest("/api/subscriptions/sync");

        if (result.confirmed) {

            if (subscriptionPollTimer) {
                clearInterval(subscriptionPollTimer);
                subscriptionPollTimer = null;
            }

            await loadSubscription();

            const message = document.getElementById("subscriptionMessage");

            if (message) {
                message.textContent =
                    "Pagamento confirmado! Sua assinatura foi atualizada.";
                message.style.color = "#36d399";
            }
        }

    } catch (error) {

        console.error("Erro ao verificar pagamento:", error);

    } finally {

        subscriptionSyncInProgress = false;

    }
}


// ======================================
// INICIAR VERIFICAÇÃO AUTOMÁTICA
// ======================================

function startSubscriptionPolling() {

    if (subscriptionPollTimer) {
        clearInterval(subscriptionPollTimer);
    }

    checkSubscriptionPayment();

    subscriptionPollTimer = setInterval(
        checkSubscriptionPayment,
        5000
    );

}

// ======================================
// GERAR PAGAMENTO PIX - PLANOS CATALOGPRO
// ======================================


document.querySelectorAll(".plan-select-btn").forEach(button => {

    button.addEventListener("click", async () => {

        const message = document.getElementById("subscriptionMessage");

        if (!message || button.disabled) return;

        const selectedPlan = button.dataset.plan;

        if (!["basico", "popular", "pro"].includes(selectedPlan)) {
            message.textContent = "Plano selecionado inválido.";
            message.style.color = "#ff7373";
            return;
        }

        const originalText = button.textContent;

        // Evita vários checkouts simultâneos na interface.
        document.querySelectorAll(".plan-select-btn").forEach(item => {
            item.disabled = true;
        });

        button.textContent = "Processando...";
        message.style.color = "";
        message.textContent = "Preparando sua cobrança Pix...";

        try {

            const data = await apiRequest("/api/subscriptions/checkout", {
                method: "POST",
                body: JSON.stringify({
                    plan: selectedPlan
                })
            });

            // Downgrade programado.
            if (data.scheduled) {

                document.getElementById("pixPaymentBox")?.remove();

                await loadSubscription();

                message.style.color = "#a58aff";
                message.textContent =
                    data.message || "Seu downgrade foi programado para o vencimento.";

                return;
            }

            // Downgrade cancelado.
            if (data.cancelled) {

                document.getElementById("pixPaymentBox")?.remove();

                await loadSubscription();

                message.style.color = "#36d399";
                message.textContent =
                    data.message || "Downgrade cancelado com sucesso.";

                return;
            }

            // Pagamento já confirmado.
            if (data.confirmed) {

                document.getElementById("pixPaymentBox")?.remove();

                await loadSubscription();

                message.style.color = "#36d399";
                message.textContent =
                    "Pagamento confirmado! Seu plano foi atualizado.";

                return;
            }

            // Verifica se o backend retornou o código Pix.
            if (!data.qr_code) {
                throw new Error(
                    data.error || "O Mercado Pago não retornou o QR Code Pix."
                );
            }

            // Exibe o pagamento Pix.
            renderPixPayment(data);

            // Verifica automaticamente se o pagamento foi aprovado.
            startSubscriptionPolling();

        } catch (error) {

            console.error("Erro ao gerar Pix:", error);

            message.style.color = "#ff7373";
            message.textContent =
                error.message || "Não foi possível gerar o Pix.";

        } finally {

            document.querySelectorAll(".plan-select-btn").forEach(item => {
                item.disabled = false;
            });

            button.textContent = originalText;
        }

    });

});

// ======================================
// MERCADO PAGO - CONECTAR CONTA DO VENDEDOR
// ======================================

const connectMercadoPagoBtn = document.getElementById(
    "connectMercadoPagoBtn"
);

const mercadoPagoConnectionStatus = document.getElementById(
    "mercadoPagoConnectionStatus"
);

async function checkMercadoPagoStatus() {
    if (!selectedBotStoreId) {
        if (mercadoPagoConnectionStatus) {
            mercadoPagoConnectionStatus.textContent =
                "Selecione uma loja primeiro.";
        }
        return;
    }

    try {
        const data = await apiRequest(
            `/api/payments/mercadopago/status/${encodeURIComponent(selectedBotStoreId)}`
        );

        if (mercadoPagoConnectionStatus) {
            mercadoPagoConnectionStatus.textContent = data.connected
                ? "Mercado Pago conectado"
                : "Mercado Pago não conectado";
        }
    } catch (error) {
        console.error("Erro ao consultar Mercado Pago:", error);

        if (mercadoPagoConnectionStatus) {
            mercadoPagoConnectionStatus.textContent =
                "Não foi possível verificar a conexão.";
        }
    }
}

connectMercadoPagoBtn?.addEventListener("click", async () => {
    if (!selectedBotStoreId) {
        if (mercadoPagoConnectionStatus) {
            mercadoPagoConnectionStatus.textContent =
                "Selecione uma loja antes de conectar.";
        }
        return;
    }

    connectMercadoPagoBtn.disabled = true;
    connectMercadoPagoBtn.textContent = "Conectando...";

    try {
        const data = await apiRequest(
            "/api/payments/mercadopago/connect",
            {
                method: "POST",
                body: JSON.stringify({
                    storeId: selectedBotStoreId
                })
            }
        );

        if (!data.authorization_url) {
            throw new Error("O servidor não retornou a URL de autorização.");
        }

        window.location.href = data.authorization_url;

    } catch (error) {
        console.error("Erro ao conectar Mercado Pago:", error);

        if (mercadoPagoConnectionStatus) {
            mercadoPagoConnectionStatus.textContent = error.message;
        }

        connectMercadoPagoBtn.disabled = false;
        connectMercadoPagoBtn.textContent = "Conectar Mercado Pago";
    }
});

document.getElementById("botStoreSelect")?.addEventListener(
    "change",
    checkMercadoPagoStatus
);

// ======================================
// RETORNO DO MERCADO PAGO
// ======================================

if (mpReturnStatus) {
    const botMenuLink = document.querySelector(
        '.sidebar nav a[data-page="bot"]'
    );

    if (botMenuLink) {
        botMenuLink.click();
    }

    window.history.replaceState(
        {},
        document.title,
        window.location.pathname
    );
}


// ======================================
// RELATÓRIOS FINANCEIROS - SOMENTE HOJE
// ======================================

const reportStoreSelect = document.getElementById("reportStoreSelect");
const reportExpenseForm = document.getElementById("reportExpenseForm");
const exportReportBtn = document.getElementById("exportReportBtn");

let selectedReportStoreId = "";
let currentReportData = null;
let reportLoading = false;
let reportDayWatcher = null;
let lastReportDate = "";

// ======================================
// DATA DE BRASÍLIA
// ======================================

function getSaoPauloDate() {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Sao_Paulo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(new Date());

    const values = {};

    parts.forEach(part => {
        values[part.type] = part.value;
    });

    return `${values.year}-${values.month}-${values.day}`;
}

function updateReportCurrentDate() {
    const element = document.getElementById("reportCurrentDate");

    if (!element) return;

    element.textContent = new Date().toLocaleDateString("pt-BR", {
        timeZone: "America/Sao_Paulo",
        weekday: "long",
        day: "2-digit",
        month: "long",
        year: "numeric"
    });
}

// ======================================
// ATUALIZAÇÃO AUTOMÁTICA À MEIA-NOITE
// ======================================

function startReportDayWatcher() {
    if (reportDayWatcher) return;

    lastReportDate = getSaoPauloDate();

    reportDayWatcher = setInterval(async () => {
        const currentDate = getSaoPauloDate();

        if (currentDate !== lastReportDate) {
            lastReportDate = currentDate;

            updateReportCurrentDate();

            if (selectedReportStoreId) {
                await loadReports();
            }
        }
    }, 15000);
}

// Atualiza quando o usuário retorna à aba
document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible") return;

    const currentDate = getSaoPauloDate();

    if (currentDate !== lastReportDate) {
        lastReportDate = currentDate;
        updateReportCurrentDate();

        if (selectedReportStoreId) {
            await loadReports();
        }
    }
});

// ======================================
// FORMATAR DATA
// ======================================

function formatReportDate(value) {
    if (!value) return "-";

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) return "-";

    return date.toLocaleString("pt-BR", {
        timeZone: "America/Sao_Paulo",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
    });
}

// ======================================
// MENSAGENS
// ======================================

function setReportMessage(message, color = "#a0a8c0") {
    const element = document.getElementById("expenseFormMessage");

    if (element) {
        element.textContent = message;
        element.style.color = color;
    }
}

// ======================================
// CARREGAR LOJAS
// ======================================

async function loadReportStores() {
    if (!reportStoreSelect) return;

    updateReportCurrentDate();
    startReportDayWatcher();

    try {
        reportStoreSelect.innerHTML =
            '<option value="">Carregando lojas...</option>';

        const data = await apiRequest("/api/stores");
        const stores = data.stores || [];

        userStores = stores;
        reportStoreSelect.innerHTML = "";

        if (stores.length === 0) {
            reportStoreSelect.innerHTML =
                '<option value="">Nenhuma loja cadastrada</option>';

            selectedReportStoreId = "";
            currentReportData = null;

            updateReportSummary(null);

            renderReportEmpty(
                "Nenhuma loja cadastrada",
                "Crie uma loja para começar a acompanhar suas finanças."
            );

            return;
        }

        stores.forEach(store => {
            const option = document.createElement("option");
            option.value = store.id;
            option.textContent = store.name;
            reportStoreSelect.appendChild(option);
        });

        if (!stores.some(store => store.id === selectedReportStoreId)) {
            selectedReportStoreId = stores[0].id;
        }

        reportStoreSelect.value = selectedReportStoreId;

        await loadReports();

    } catch (error) {
        console.error("Erro ao carregar lojas dos relatórios:", error);

        reportStoreSelect.innerHTML =
            '<option value="">Erro ao carregar lojas</option>';

        renderReportEmpty(
            "Erro ao carregar relatórios",
            error.message
        );
    }
}

// ======================================
// CARREGAR RELATÓRIO DE HOJE
// ======================================

async function loadReports() {
    if (!selectedReportStoreId || reportLoading) return;

    reportLoading = true;

    const chart = document.getElementById("reportChart");
    const transactions = document.getElementById("reportTransactions");

    if (chart) {
        chart.innerHTML =
            '<p class="report-loading">Carregando movimentações de hoje...</p>';
    }

    try {
        const params = new URLSearchParams({
            storeId: selectedReportStoreId
        });

        const data = await apiRequest(
            `/api/reports?${params.toString()}`
        );

        currentReportData = data;

        updateReportCurrentDate();
        updateReportSummary(data.summary);
        renderReportChart(data.chart || []);
        renderReportTransactions(data.transactions || []);

        setReportMessage("");

    } catch (error) {
        console.error("Erro ao carregar relatório:", error);

        currentReportData = null;

        renderReportEmpty(
            "Não foi possível carregar o relatório",
            error.message
        );

        if (transactions) {
            transactions.innerHTML = `
                <div class="report-empty">
                    <h3>Erro ao carregar movimentações</h3>
                    <p>${escapeHTML(error.message)}</p>
                </div>
            `;
        }

    } finally {
        reportLoading = false;
    }
}

// ======================================
// ATUALIZAR INDICADORES
// ======================================

function updateReportSummary(summary) {
    const income = document.getElementById("reportIncome");
    const expenses = document.getElementById("reportExpenses");
    const balance = document.getElementById("reportBalance");

    const salesCount = document.getElementById("reportSalesCount");
    const expensesCount = document.getElementById("reportExpensesCount");

    if (!summary) {
        if (income) income.textContent = formatPrice(0);
        if (expenses) expenses.textContent = formatPrice(0);
        if (balance) balance.textContent = formatPrice(0);

        if (salesCount) salesCount.textContent = "0 vendas aprovadas";
        if (expensesCount) expensesCount.textContent = "0 despesas registradas";

        if (balance) balance.style.color = "#36d399";

        return;
    }

    if (income) income.textContent = formatPrice(summary.income);
    if (expenses) expenses.textContent = formatPrice(summary.expenses);
    if (balance) balance.textContent = formatPrice(summary.balance);

    if (salesCount) {
        salesCount.textContent =
            `${summary.salesCount} vendas aprovadas`;
    }

    if (expensesCount) {
        expensesCount.textContent =
            `${summary.expensesCount} despesas registradas`;
    }

    if (balance) {
        balance.style.color =
            Number(summary.balance) >= 0 ? "#36d399" : "#ff6464";
    }
}

// ======================================
// GRÁFICO FINANCEIRO
// ======================================

function renderReportChart(chartData) {
    const container = document.getElementById("reportChart");

    if (!container) return;

    if (!chartData.length) {
        container.innerHTML = `
            <div class="report-empty">
                <span>📊</span>
                <h3>Nenhuma movimentação hoje</h3>
                <p>As movimentações deste dia aparecerão aqui.</p>
            </div>
        `;
        return;
    }

    const maxValue = Math.max(
        1,
        ...chartData.map(item =>
            Math.max(Number(item.income), Number(item.expenses))
        )
    );

    const legend = document.createElement("div");
    legend.className = "report-chart-legend";

    legend.innerHTML = `
        <span><i class="report-legend-income"></i> Entradas</span>
        <span><i class="report-legend-expense"></i> Saídas</span>
    `;

    const chart = document.createElement("div");
    chart.className = "report-chart-bars";

    chartData.forEach(item => {
        const incomeValue = Number(item.income) || 0;
        const expenseValue = Number(item.expenses) || 0;

        const group = document.createElement("div");
        group.className = "report-chart-day";

        const bars = document.createElement("div");
        bars.className = "report-chart-day-bars";

        const incomeBar = document.createElement("div");
        incomeBar.className = "report-bar report-bar-income";
        incomeBar.style.height =
            `${Math.max(incomeValue > 0 ? 4 : 0, incomeValue / maxValue * 150)}px`;
        incomeBar.title = `Entradas: ${formatPrice(incomeValue)}`;

        const expenseBar = document.createElement("div");
        expenseBar.className = "report-bar report-bar-expense";
        expenseBar.style.height =
            `${Math.max(expenseValue > 0 ? 4 : 0, expenseValue / maxValue * 150)}px`;
        expenseBar.title = `Saídas: ${formatPrice(expenseValue)}`;

        bars.append(incomeBar, expenseBar);

        const date = document.createElement("span");
        date.className = "report-chart-date";
        date.textContent = "Hoje";

        group.append(bars, date);
        chart.appendChild(group);
    });

    container.innerHTML = "";
    container.append(legend, chart);
}

// ======================================
// HISTÓRICO DE MOVIMENTAÇÕES
// ======================================

function renderReportTransactions(transactions) {
    const container = document.getElementById("reportTransactions");

    if (!container) return;

    container.innerHTML = "";

    if (!transactions.length) {
        container.innerHTML = `
            <div class="report-empty">
                <span>💰</span>
                <h3>Nenhuma movimentação hoje</h3>
                <p>As vendas aprovadas e despesas aparecerão aqui.</p>
            </div>
        `;
        return;
    }

    transactions.forEach(transaction => {
        const isIncome = transaction.type === "income";

        const item = document.createElement("article");
        item.className = "report-transaction";

        const icon = document.createElement("div");
        icon.className =
            `report-transaction-icon ${isIncome ? "income" : "expense"}`;
        icon.textContent = isIncome ? "↗" : "↘";

        const details = document.createElement("div");
        details.className = "report-transaction-details";

        const title = document.createElement("strong");
        title.textContent = transaction.description || "Movimentação";

        const metadata = document.createElement("span");
        metadata.textContent =
            `${transaction.category || "Geral"} • ${formatReportDate(transaction.created_at)}`;

        details.append(title, metadata);

        const amount = document.createElement("strong");
        amount.className =
            `report-transaction-amount ${isIncome ? "income" : "expense"}`;

        amount.textContent =
            `${isIncome ? "+" : "-"} ${formatPrice(transaction.amount)}`;

        item.append(icon, details, amount);
        container.appendChild(item);
    });
}

// ======================================
// ESTADO VAZIO
// ======================================

function renderReportEmpty(title, description) {
    const chart = document.getElementById("reportChart");

    if (chart) {
        chart.innerHTML = `
            <div class="report-empty">
                <span>📊</span>
                <h3>${escapeHTML(title)}</h3>
                <p>${escapeHTML(description)}</p>
            </div>
        `;
    }

    const transactions = document.getElementById("reportTransactions");

    if (transactions) {
        transactions.innerHTML = `
            <div class="report-empty">
                <span>💰</span>
                <h3>Nenhuma movimentação encontrada</h3>
                <p>As vendas e despesas aparecerão aqui.</p>
            </div>
        `;
    }
}

// ======================================
// TROCAR LOJA
// ======================================

reportStoreSelect?.addEventListener("change", async () => {
    selectedReportStoreId = reportStoreSelect.value;
    currentReportData = null;

    await loadReports();
});

// ======================================
// REGISTRAR DESPESA
// ======================================

reportExpenseForm?.addEventListener("submit", async event => {
    event.preventDefault();

    if (!selectedReportStoreId) {
        setReportMessage("Selecione uma loja primeiro.", "#f0b429");
        return;
    }

    const description =
        document.getElementById("expenseDescription")?.value.trim();

    const amount =
        Number(document.getElementById("expenseAmount")?.value);

    const category =
        document.getElementById("expenseCategory")?.value || "Geral";

    const button = document.getElementById("saveExpenseBtn");

    if (!description || description.length < 2) {
        setReportMessage("Informe uma descrição válida.", "#ff6464");
        return;
    }

    if (!Number.isFinite(amount) || amount <= 0) {
        setReportMessage("Informe um valor válido.", "#ff6464");
        return;
    }

    if (button) {
        button.disabled = true;
        button.textContent = "Registrando...";
    }

    try {
        const result = await apiRequest("/api/reports/expenses", {
            method: "POST",
            body: JSON.stringify({
                storeId: selectedReportStoreId,
                description,
                amount,
                category
            })
        });

        reportExpenseForm.reset();

        setReportMessage(
            result.message || "Despesa registrada com sucesso!",
            "#36d399"
        );

        await loadReports();

    } catch (error) {
        setReportMessage(error.message, "#ff6464");

    } finally {
        if (button) {
            button.disabled = false;
            button.textContent = "+ Registrar despesa";
        }
    }
});

// ======================================
// EXPORTAR RELATÓRIO PARA PDF
// ======================================

exportReportBtn?.addEventListener("click", () => {
    if (!currentReportData) {
        alert("Carregue um relatório antes de exportar.");
        return;
    }

    const report = currentReportData;
    const selectedStore = userStores.find(
        store => store.id === selectedReportStoreId
    );

    const summary = report.summary || {};
    const transactions = report.transactions || [];
    const reportDate = report.date || getSaoPauloDate();
    const [year, month, day] = reportDate.split("-");
    const formattedReportDate = `${day}/${month}/${year}`;

    const printWindow = window.open("", "_blank");

    if (!printWindow) {
        alert("Permita a abertura de janelas para exportar o relatório.");
        return;
    }

    const transactionRows = transactions.map(item => {
        const isIncome = item.type === "income";

        return `
            <tr>
                <td>${escapeHTML(item.description)}</td>
                <td>${escapeHTML(item.category)}</td>
                <td>${formatReportDate(item.created_at)}</td>
                <td class="${isIncome ? "income" : "expense"}">
                    ${isIncome ? "+" : "-"} ${formatPrice(item.amount)}
                </td>
            </tr>
        `;
    }).join("");

    printWindow.document.write(`
        <!DOCTYPE html>
        <html lang="pt-BR">
        <head>
            <meta charset="UTF-8">
            <title>Relatório financeiro - CatalogPro</title>
            <style>
                body {
                    font-family: Arial, sans-serif;
                    color: #222;
                    padding: 35px;
                }

                h1 { margin-bottom: 5px; }
                p { color: #666; }

                .cards {
                    display: grid;
                    grid-template-columns: repeat(3, 1fr);
                    gap: 15px;
                    margin: 30px 0;
                }

                .card {
                    border: 1px solid #ddd;
                    border-radius: 10px;
                    padding: 15px;
                }

                .card span {
                    display: block;
                    color: #666;
                    margin-bottom: 8px;
                }

                .card strong { font-size: 20px; }

                table {
                    width: 100%;
                    border-collapse: collapse;
                    margin-top: 20px;
                }

                th, td {
                    border-bottom: 1px solid #ddd;
                    padding: 12px 8px;
                    text-align: left;
                    font-size: 12px;
                }

                th { background: #f3f3f3; }

                .income { color: #12865b; }
                .expense { color: #d33; }

                @media print {
                    body { padding: 0; }
                }
            </style>
        </head>
        <body>
            <h1>Relatório financeiro</h1>
            <p>CatalogPro • ${escapeHTML(selectedStore?.name || "Loja")}</p>
            <p>Data do relatório: ${formattedReportDate}</p>

            <div class="cards">
                <div class="card">
                    <span>Entradas</span>
                    <strong>${formatPrice(summary.income)}</strong>
                </div>

                <div class="card">
                    <span>Saídas</span>
                    <strong>${formatPrice(summary.expenses)}</strong>
                </div>

                <div class="card">
                    <span>Resultado</span>
                    <strong>${formatPrice(summary.balance)}</strong>
                </div>
            </div>

            <p>Vendas aprovadas: ${Number(summary.salesCount || 0)}</p>
            <p>Despesas registradas: ${Number(summary.expensesCount || 0)}</p>

            <h2>Histórico financeiro</h2>

            <table>
                <thead>
                    <tr>
                        <th>Descrição</th>
                        <th>Categoria</th>
                        <th>Data</th>
                        <th>Valor</th>
                    </tr>
                </thead>
                <tbody>
                    ${transactionRows || "<tr><td colspan='4'>Nenhuma movimentação.</td></tr>"}
                </tbody>
            </table>

            <script>
                window.onload = () => window.print();
            <\/script>
        </body>
        </html>
    `);

    printWindow.document.close();
});


// ======================================
// ADMINISTRAÇÃO CATALOGPRO
// ======================================

const adminMenuLink = document.getElementById("adminMenuLink");
const adminClientSearch = document.getElementById("adminClientSearch");
const adminClientFilter = document.getElementById("adminClientFilter");

let adminClients = [];
let adminAuthorized = false;

// ======================================
// FORMATAR DATA
// ======================================

function formatAdminDate(value) {
    if (!value) return "Não informado";

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) return "Data inválida";

    return date.toLocaleString("pt-BR", {
        timeZone: "America/Sao_Paulo",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
    });
}

// ======================================
// FORMATAR VALORES
// ======================================

function formatAdminMoney(value) {
    if (value === null || value === undefined || value === "") {
        return "Não informado";
    }

    return Number(value).toLocaleString("pt-BR", {
        style: "currency",
        currency: "BRL"
    });
}

// ======================================
// ATUALIZAR TEXTOS
// ======================================

function setAdminText(id, value) {
    const element = document.getElementById(id);

    if (element) {
        element.textContent = value;
    }
}

// ======================================
// STATUS DA ASSINATURA
// ======================================

function getAdminStatus(client) {
    const status = String(
        client.display_status ||
        client.subscription_status ||
        client.status ||
        "none"
    ).toLowerCase();

    const statuses = {
        active: {
            label: "Ativa",
            className: "active"
        },
        pending: {
            label: "Pendente",
            className: "pending"
        },
        expired: {
            label: "Vencida",
            className: "expired"
        },
        none: {
            label: "Sem assinatura",
            className: "none"
        },
        cancelled: {
            label: "Cancelada",
            className: "expired"
        }
    };

    return statuses[status] || statuses.none;
}

// ======================================
// VERIFICAR ACESSO ADMINISTRATIVO
// ======================================

async function checkAdminAccess() {
    if (!adminMenuLink) return;

    try {
        const data = await apiRequest("/api/admin/dashboard");

        adminAuthorized = true;
        adminMenuLink.hidden = false;

        renderAdminDashboard(data);

    } catch (error) {
        adminAuthorized = false;
        adminMenuLink.hidden = true;

        if (error.message !== "Acesso restrito ao administrador.") {
            console.warn(
                "Administração indisponível:",
                error.message
            );
        }
    }
}

// ======================================
// CARREGAR DADOS ADMINISTRATIVOS
// ======================================

async function loadAdminData() {
    if (!adminAuthorized) return;

    const clientsList = document.getElementById("adminClientsList");

    if (clientsList) {
        clientsList.textContent = "Carregando clientes...";
    }

    try {
        const data = await apiRequest("/api/admin/dashboard");

        renderAdminDashboard(data);

    } catch (error) {
        console.error("Erro ao carregar administração:", error);

        if (clientsList) {
            clientsList.textContent = error.message;
        }
    }
}

// ======================================
// RENDERIZAR CLIENTES
// ======================================

function renderAdminClients() {
    const container = document.getElementById("adminClientsList");

    if (!container) return;

    const search = (
        adminClientSearch?.value || ""
    ).trim().toLowerCase();

    const selectedFilter = adminClientFilter?.value || "all";

    const filteredClients = adminClients.filter(client => {
        const name = String(client.name || "").toLowerCase();
        const email = String(client.email || "").toLowerCase();

        const matchesSearch =
            name.includes(search) ||
            email.includes(search);

        const status = getAdminStatus(client);
        const matchesFilter =
            selectedFilter === "all" ||
            status.className === selectedFilter;

        return matchesSearch && matchesFilter;
    });

    container.innerHTML = "";

    setAdminText(
        "adminTotalClientsLabel",
        `${filteredClients.length} CLIENTE(S)`
    );

    if (filteredClients.length === 0) {
        container.textContent =
            "Nenhum cliente encontrado com esses filtros.";

        return;
    }

    filteredClients.forEach(client => {
        const item = document.createElement("article");
        item.className = "admin-client-item";

        // Informações do cliente
        const info = document.createElement("div");
        info.className = "admin-client-info";

        const name = document.createElement("strong");
        name.textContent = client.name || "Cliente";

        const email = document.createElement("span");
        email.textContent = client.email || "E-mail não informado";

        info.append(name, email);

        // Status
        const status = getAdminStatus(client);

        const statusElement = document.createElement("span");
        statusElement.className =
            `admin-client-status ${status.className}`;

        statusElement.textContent = status.label;

        // Informações da assinatura
        const details = document.createElement("div");
        details.className = "admin-client-details";

        const plan = document.createElement("small");
        plan.textContent = client.plan
            ? `Plano: ${client.plan}`
            : "Plano: Não contratado";

        const paymentDate = document.createElement("small");

        const lastPaymentDate =
            client.last_payment_date ||
            client.last_payment_paid_at ||
            client.paid_at;

        paymentDate.textContent = lastPaymentDate
            ? `Último pagamento: ${formatAdminDate(lastPaymentDate)}`
            : "Último pagamento: Não registrado";

        const paymentAmount = document.createElement("small");

        paymentAmount.textContent =
            `Valor: ${formatAdminMoney(client.last_payment_amount)}`;

        const expiry = document.createElement("small");

        expiry.textContent = client.expires_at
            ? `Vencimento: ${formatAdminDate(client.expires_at)}`
            : "Sem vencimento registrado";

        details.append(
            plan,
            paymentDate,
            paymentAmount,
            expiry
        );

        // Botão de detalhes
        const detailsButton = document.createElement("button");
        detailsButton.type = "button";
        detailsButton.className = "admin-view-client";
        detailsButton.textContent = "Ver detalhes";

        detailsButton.addEventListener("click", () => {
            loadAdminClientDetails(client.id);
        });

        item.append(
            info,
            statusElement,
            details,
            detailsButton
        );

        container.appendChild(item);
    });
}

// ======================================
// RENDERIZAR VENCIMENTOS
// ======================================

function renderAdminExpiring() {
    const container = document.getElementById("adminExpiringList");

    if (!container) return;

    const now = Date.now();
    const next30Days = now + (30 * 24 * 60 * 60 * 1000);

    const expiring = adminClients.filter(client => {
        if (getAdminStatus(client).className !== "active") {
            return false;
        }

        if (!client.expires_at) return false;

        const expiry = new Date(client.expires_at).getTime();

        return expiry >= now && expiry <= next30Days;
    });

    container.innerHTML = "";

    if (expiring.length === 0) {
        container.textContent =
            "Nenhuma assinatura vencendo nos próximos 30 dias.";

        return;
    }

    expiring.sort((a, b) =>
        new Date(a.expires_at) - new Date(b.expires_at)
    );

    expiring.forEach(client => {
        const item = document.createElement("article");
        item.className = "card admin-expiring-card";

        const name = document.createElement("strong");
        name.textContent = client.name || client.email || "Cliente";

        const date = document.createElement("p");
        date.textContent =
            `Vence em: ${formatAdminDate(client.expires_at)}`;

        const days = document.createElement("p");
        days.textContent =
            `Dias restantes: ${client.days_remaining ?? "—"}`;

        item.append(name, date, days);

        container.appendChild(item);
    });
}

// ======================================
// DETALHES DO CLIENTE
// ======================================

async function loadAdminClientDetails(clientId) {
    if (!adminAuthorized || !clientId) return;

    const panel = document.getElementById("adminClientDetails");
    const content = document.getElementById("adminClientDetailsContent");
    const paymentHistory = document.getElementById("adminClientPaymentHistory");

    if (!panel || !content || !paymentHistory) return;

    panel.hidden = false;
    content.textContent = "Carregando informações do cliente...";
    paymentHistory.textContent = "Carregando pagamentos...";

    panel.scrollIntoView({
        behavior: "smooth",
        block: "start"
    });

    try {
        const data = await apiRequest(
            `/api/admin/clients/${encodeURIComponent(clientId)}`
        );

        const client = data.client;

        if (!client) {
            throw new Error("Cliente não encontrado.");
        }

        content.innerHTML = "";

        const status = getAdminStatus(client);

        const fields = [
            ["Nome", client.name || "Não informado"],
            ["E-mail", client.email || "Não informado"],
            ["Status", status.label],
            ["Plano", client.plan || "Nenhum"],
            ["Valor do plano", formatAdminMoney(client.price)],
            ["Cadastro", formatAdminDate(client.registered_at)],
            ["Início da assinatura", formatAdminDate(client.started_at)],
            ["Vencimento", formatAdminDate(client.expires_at)],
            ["Último acesso", formatAdminDate(client.last_seen_at)]
        ];

        const grid = document.createElement("div");
        grid.className = "admin-client-detail-grid";

        fields.forEach(([label, value]) => {
            const field = document.createElement("div");
            field.className = "admin-detail-field";

            const title = document.createElement("small");
            title.textContent = label;

            const text = document.createElement("strong");
            text.textContent = value;

            field.append(title, text);
            grid.appendChild(field);
        });

        content.appendChild(grid);

        // Histórico de pagamentos
        paymentHistory.innerHTML = "";

        const payments = Array.isArray(data.payments)
            ? data.payments
            : [];

        if (payments.length === 0) {
            paymentHistory.textContent =
                "Nenhum pagamento registrado para este cliente.";

            return;
        }

        payments.forEach(payment => {
            const item = document.createElement("article");
            item.className = "admin-payment-item";

            const paymentInfo = document.createElement("div");

            const amount = document.createElement("strong");
            amount.textContent = formatAdminMoney(payment.amount);

            const date = document.createElement("small");
            date.textContent =
                `Data: ${formatAdminDate(
                    payment.paid_at || payment.created_at
                )}`;

            paymentInfo.append(amount, date);

            const paymentStatus = document.createElement("span");
            paymentStatus.className = "admin-payment-status";

            const rawStatus = String(
                payment.status || "unknown"
            ).toLowerCase();

            const paymentLabels = {
                approved: "Aprovado",
                pending: "Pendente",
                rejected: "Rejeitado",
                cancelled: "Cancelado",
                refunded: "Reembolsado",
                authorized: "Autorizado",
                in_process: "Em análise"
            };

            paymentStatus.textContent =
                paymentLabels[rawStatus] || rawStatus;

            item.append(paymentInfo, paymentStatus);

            paymentHistory.appendChild(item);
        });

    } catch (error) {
        console.error("Erro ao carregar detalhes do cliente:", error);

        content.textContent =
            `Não foi possível carregar os detalhes: ${error.message}`;

        paymentHistory.textContent =
            "Não foi possível carregar o histórico de pagamentos.";
    }
}

// ======================================
// FECHAR DETALHES DO CLIENTE
// ======================================

document
    .getElementById("adminCloseClientDetails")
    ?.addEventListener("click", () => {
        const panel = document.getElementById("adminClientDetails");

        if (panel) {
            panel.hidden = true;
        }
    });

// ======================================
// RENDERIZAR PAINEL ADMINISTRATIVO
// ======================================

function renderAdminDashboard(data) {
    const stats = data.stats || {};

    adminClients = Array.isArray(data.clients)
        ? data.clients
        : [];

    setAdminText("adminTotalClients", stats.total_clients ?? 0);
    setAdminText("adminOnlineUsers", stats.online_users ?? 0);
    setAdminText("adminActiveSubscriptions", stats.active_subscriptions ?? 0);
    setAdminText("adminPendingSubscriptions", stats.pending_subscriptions ?? 0);
    setAdminText("adminExpiredSubscriptions", stats.expired_subscriptions ?? 0);

    const revenue = Number(stats.monthly_revenue || 0);

    setAdminText(
        "adminMonthlyRevenue",
        revenue.toLocaleString("pt-BR", {
            style: "currency",
            currency: "BRL"
        })
    );

    renderAdminClients();
    renderAdminExpiring();

    const activityContainer =
        document.getElementById("adminRecentActivity");

    if (!activityContainer) return;

    activityContainer.innerHTML = "";

    const activities = Array.isArray(data.activities)
        ? data.activities
        : [];

    if (activities.length === 0) {
        activityContainer.textContent =
            "Nenhuma atividade registrada.";

        return;
    }

    activities.forEach(activity => {
        const item = document.createElement("article");
        item.className = "admin-activity-item";

        const name = document.createElement("strong");
        name.textContent =
            activity.name || activity.email || "Cliente";

        const description = document.createElement("p");
        description.textContent =
            activity.description || "Atividade registrada";

        const date = document.createElement("small");
        date.textContent =
            formatAdminDate(activity.activity_date);

        item.append(name, description, date);
        activityContainer.appendChild(item);
    });
}

// ======================================
// EVENTOS DE PESQUISA E FILTRO
// ======================================

adminClientSearch?.addEventListener("input", renderAdminClients);

adminClientFilter?.addEventListener("change", renderAdminClients);

// ======================================
// INICIALIZAÇÃO DO CATALOGPRO
// ======================================

document.addEventListener("DOMContentLoaded", async () => {
    await Promise.allSettled([
        loadDashboard(),
        loadSubscription(),
        loadProfile()
    ]);

    checkAdminAccess();
});

// ======================================
// SAIR DA CONTA
// ======================================

const logoutAccountBtn = document.getElementById("logoutAccountBtn");

if (logoutAccountBtn) {
    logoutAccountBtn.addEventListener("click", () => {
        const confirmar = confirm("Deseja realmente sair da sua conta?");

        if (!confirmar) return;

        localStorage.removeItem("catalogpro_token");
        window.location.href = "/login.html";
    });
}
