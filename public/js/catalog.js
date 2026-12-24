
const params = new URLSearchParams(window.location.search);
const slug = params.get("loja");

const storeName = document.getElementById("catalogStoreName");
const productsContainer = document.getElementById("catalogProducts");

async function loadCatalog() {
    try {
        if (!slug) {
            throw new Error("Endereço da loja não informado.");
        }

        const response = await fetch(
            `/api/stores/public/${encodeURIComponent(slug)}`
        );

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || "Erro ao carregar loja.");
        }

        storeName.textContent = data.store.name;

        document.title = `${data.store.name} | CatalogPro`;

        productsContainer.innerHTML = "";

        if (data.products.length === 0) {
            productsContainer.textContent =
                "Esta loja ainda não possui produtos disponíveis.";
            return;
        }

        data.products.forEach(product => {
            const card = document.createElement("article");
            card.className = "catalog-product-card";

            const image = document.createElement("img");

            image.className = "catalog-product-image";

            image.src = product.image_url ||
                "https://placehold.co/400x300/252538/ffffff?text=Produto";

            image.alt = product.name;

            image.onerror = () => {
                image.onerror = null;
                image.src =
                    "https://placehold.co/400x300/252538/ffffff?text=Produto";
            };

            const info = document.createElement("div");
            info.className = "catalog-product-info";

            const name = document.createElement("h3");
            name.textContent = product.name;

            const description = document.createElement("p");
            description.textContent =
                product.description || "Sem descrição disponível.";

            const price = document.createElement("strong");

            price.textContent = Number(product.price).toLocaleString(
                "pt-BR",
                {
                    style: "currency",
                    currency: "BRL"
                }
            );

            info.append(name, description, price);

            card.append(image, info);

            productsContainer.appendChild(card);
        });

    } catch (error) {
        storeName.textContent = "Catálogo indisponível";

        productsContainer.textContent = error.message;

        console.error(error);
    }
}

loadCatalog();
