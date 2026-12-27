
const token = localStorage.getItem("catalogpro_token");

const params = new URLSearchParams(window.location.search);
const storeId = params.get("id");

if (!token) {
    window.location.href = "/login.html";
}

if (!storeId) {
    window.location.href = "/";
}

async function apiRequest(url, options = {}) {
    const response = await fetch(url, {
        ...options,
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
            ...options.headers
        }
    });

    if (response.status === 401) {
        localStorage.removeItem("catalogpro_token");
        window.location.href = "/login.html";
        throw new Error("Sessão expirada.");
    }

    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.error || "Erro na requisição.");
    }

    return data;
}

// ELEMENTOS DO MODAL

const productModal = document.getElementById("productModal");
const productForm = document.getElementById("productForm");
const productMessage = document.getElementById("productMessage");

let editingProductId = null;

// ABRIR MODAL DE CADASTRO

function openProductModal() {
    editingProductId = null;

    productForm.reset();
    productMessage.textContent = "";

    document.getElementById("modalTitle").textContent = "Novo produto";

    document.getElementById("modalSubtitle").textContent =
        "Adicione um produto à sua loja.";

    document.getElementById("saveProductBtn").textContent =
        "Cadastrar produto";

    productModal.style.display = "flex";
    productModal.classList.add("show");
}

// ABRIR MODAL DE EDIÇÃO

function openEditProductModal(product) {
    editingProductId = product.id;

    productMessage.textContent = "";

    document.getElementById("modalTitle").textContent = "Editar produto";

    document.getElementById("modalSubtitle").textContent =
        "Atualize as informações do seu produto.";

    document.getElementById("productName").value = product.name;

    document.getElementById("productDescription").value =
        product.description || "";

    document.getElementById("productPrice").value = product.price;

    document.getElementById("productStock").value = product.stock;

    document.getElementById("productImage").value =
        product.image_url || "";

    document.getElementById("productDownload").value =
        product.download_url || "";

    document.getElementById("saveProductBtn").textContent =
        "Salvar alterações";

    productModal.classList.add("show");
}

// FECHAR MODAL

function closeProductModal() {
    productModal.style.display = "none";
    productModal.classList.remove("show");

    editingProductId = null;
    productForm.reset();
    productMessage.textContent = "";
}

// EVENTOS DOS MODAIS

document.getElementById("newProductBtn")
    .addEventListener("click", openProductModal);

document.getElementById("closeModal")
    .addEventListener("click", closeProductModal);

document.getElementById("cancelModal")
    .addEventListener("click", closeProductModal);

productModal.addEventListener("click", (event) => {
    if (event.target === productModal) {
        closeProductModal();
    }
});

// CARREGAR PRODUTOS

async function loadProducts() {
    try {
        const storeData = await apiRequest("/api/stores");

        const store = storeData.stores.find(
            item => item.id === storeId
        );

        if (!store) {
            throw new Error("Loja não encontrada.");
        }

        document.getElementById("storeName").textContent = store.name;

        const data = await apiRequest(`/api/products/${storeId}`);

        const productsList = document.getElementById("productsList");

        productsList.innerHTML = "";

        if (data.products.length === 0) {
            productsList.innerHTML =
                '<p class="empty">Sua loja ainda não possui produtos.</p>';
            return;
        }

        data.products.forEach(product => {

            const card = document.createElement("div");
            card.className = "product-card";

            const image = document.createElement("img");

            image.className = "product-image";

            image.src = product.image_url ||
                "https://placehold.co/200x200/252538/ffffff?text=Produto";

            image.alt = product.name;

            image.onerror = () => {
                image.onerror = null;
                image.src =
                    "https://placehold.co/200x200/252538/ffffff?text=Produto";
            };

            const info = document.createElement("div");
            info.className = "product-info";

            const title = document.createElement("h3");
            title.textContent = product.name;

            const description = document.createElement("p");

            description.className = "product-description";

            description.textContent =
                product.description || "Sem descrição.";

            const price = document.createElement("div");

            price.className = "product-price";

            price.textContent = Number(product.price).toLocaleString(
                "pt-BR",
                {
                    style: "currency",
                    currency: "BRL"
                }
            );

            const stock = document.createElement("p");

            stock.className = "product-stock";

            stock.textContent = `Estoque: ${product.stock}`;

            const status = document.createElement("span");

            status.className =
                `product-status ${product.active ? "active" : "inactive"}`;

            status.textContent = product.active ? "Ativo" : "Inativo";

            info.append(
                title,
                description,
                price,
                stock,
                status
            );

            const actions = document.createElement("div");

            actions.className = "product-actions";

            const editButton = document.createElement("button");

            editButton.textContent = "Editar";

            editButton.addEventListener("click", () => {
                openEditProductModal(product);
            });

            const deleteButton = document.createElement("button");

            deleteButton.textContent = "Excluir";

            deleteButton.addEventListener("click", () => {
                deleteProduct(product.id);
            });

            actions.append(editButton, deleteButton);

            card.append(image, info, actions);

            productsList.appendChild(card);
        });

    } catch (error) {
        console.error(error);
        alert(error.message || "Erro ao carregar produtos.");
    }
}

// CADASTRAR E EDITAR PRODUTOS

productForm.addEventListener("submit", async (event) => {

    event.preventDefault();

    const product = {
        name: document.getElementById("productName").value.trim(),

        description:
            document.getElementById("productDescription").value,

        price:
            Number(document.getElementById("productPrice").value),

        stock:
            Number(document.getElementById("productStock").value),

        image_url:
            document.getElementById("productImage").value || null,

        download_url:
            document.getElementById("productDownload").value || null
    };

    if (
        !product.name ||
        product.name.length < 2 ||
        !Number.isFinite(product.price) ||
        product.price < 0 ||
        !Number.isInteger(product.stock) ||
        product.stock < 0
    ) {
        productMessage.textContent = "Confira os dados informados.";
        return;
    }

    const saveButton = document.getElementById("saveProductBtn");

    const wasEditing = Boolean(editingProductId);

    saveButton.disabled = true;

    saveButton.textContent = "Salvando...";

    productMessage.textContent = "";

    try {

        if (wasEditing) {

            const existingProducts = await apiRequest(
                `/api/products/${storeId}`
            );

            const existingProduct = existingProducts.products.find(
                item => item.id === editingProductId
            );

            if (!existingProduct) {
                throw new Error("Produto não encontrado.");
            }

            await apiRequest(
                `/api/products/${storeId}/${editingProductId}`,
                {
                    method: "PUT",

                    body: JSON.stringify({
                        ...product,
                        active: existingProduct.active
                    })
                }
            );

        } else {

            await apiRequest(
                `/api/products/${storeId}`,
                {
                    method: "POST",
                    body: JSON.stringify(product)
                }
            );
        }

        closeProductModal();

        await loadProducts();

    } catch (error) {

        productMessage.textContent = error.message;

    } finally {

        saveButton.disabled = false;

        saveButton.textContent = "Cadastrar produto";
    }
});

// EXCLUIR PRODUTO

async function deleteProduct(productId) {

    if (!confirm("Tem certeza que deseja excluir este produto?")) {
        return;
    }

    try {

        await apiRequest(
            `/api/products/${storeId}/${productId}`,
            {
                method: "DELETE"
            }
        );

        await loadProducts();

        alert("Produto excluído com sucesso!");

    } catch (error) {

        alert(error.message);
    }
}

// INICIALIZAR

loadProducts();

// ======================================
// MERCADO PAGO
// ======================================

const connectMercadoPagoBtn = document.getElementById(
    "connectMercadoPagoBtn"
);

const mercadoPagoStatus = document.getElementById(
    "mercadoPagoStatus"
);

// Verificar conexão
async function checkMercadoPagoStatus() {
    try {
        const data = await apiRequest(
            `/api/payments/mercadopago/status/${storeId}`
        );

        if (data.connected) {
            mercadoPagoStatus.innerHTML =
                '<span style="color: green;">● Mercado Pago conectado</span>';

            connectMercadoPagoBtn.textContent = "Reconectar Mercado Pago";
        } else {
            mercadoPagoStatus.innerHTML =
                '<span style="color: #d97706;">● Mercado Pago não conectado</span>';

            connectMercadoPagoBtn.textContent = "Conectar Mercado Pago";
        }

    } catch (error) {
        mercadoPagoStatus.innerHTML =
            '<span style="color: #d97706;">● Configuração pendente</span>';

        console.log("Status do Mercado Pago:", error.message);
    }
}

// Iniciar conexão
connectMercadoPagoBtn.addEventListener("click", async () => {
    connectMercadoPagoBtn.disabled = true;
    connectMercadoPagoBtn.textContent = "Conectando...";

    try {
        const data = await apiRequest(
            "/api/payments/mercadopago/connect",
            {
                method: "POST",
                body: JSON.stringify({ storeId })
            }
        );

        if (!data.authorization_url) {
            throw new Error("URL de autorização não recebida.");
        }

        window.location.href = data.authorization_url;

    } catch (error) {
        alert(error.message);
        connectMercadoPagoBtn.disabled = false;
        connectMercadoPagoBtn.textContent = "Conectar Mercado Pago";
    }
});

// Inicializar
checkMercadoPagoStatus();
