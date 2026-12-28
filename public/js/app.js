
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
