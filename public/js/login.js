
const loginForm = document.getElementById("loginForm");
const message = document.getElementById("message");

loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    const email = document.getElementById("email").value;
    const password = document.getElementById("password").value;

    message.textContent = "Entrando...";

    try {
        const response = await fetch("/api/auth/login", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ email, password })
        });

        const data = await response.json();

        if (!response.ok) {
            message.textContent = data.error || "Erro ao entrar.";
            return;
        }

        localStorage.setItem("catalogpro_token", data.token);

        window.location.href = "/";
    } catch (error) {
        message.textContent = "Não foi possível conectar ao servidor.";
    }
});
