
const form = document.getElementById("forgotPasswordForm");
const message = document.getElementById("message");
const button = document.getElementById("submitButton");

form.addEventListener("submit", async (event) => {
    event.preventDefault();

    const email = document.getElementById("email").value.trim();

    if (!email) {
        message.className = "error";
        message.textContent = "Informe seu e-mail.";
        return;
    }

    button.disabled = true;
    button.textContent = "Enviando solicitação...";
    message.className = "";
    message.textContent = "";

    try {
        const response = await fetch("/api/auth/forgot-password", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ email }),
            signal: AbortSignal.timeout(15000)
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(
                data.error || "Não foi possível registrar sua solicitação."
            );
        }

        message.className = "success";
        message.textContent =
            "Solicitação confirmada! Aguarde. Nossa equipe de suporte irá analisar seu pedido e entrar em contato pelo e-mail informado.";

        form.reset();
        button.textContent = "Solicitação enviada";

    } catch (error) {
        message.className = "error";

        message.textContent = error.name === "TimeoutError"
            ? "O servidor demorou para responder. Tente novamente."
            : error.message || "Erro de conexão. Tente novamente.";

        button.disabled = false;
        button.textContent = "Enviar solicitação ao suporte";
    }
});
