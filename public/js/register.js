
const registerForm = document.getElementById("registerForm");
const message = document.getElementById("message");

registerForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    const name = document.getElementById("name").value;
    const email = document.getElementById("email").value;
    const password = document.getElementById("password").value;

    message.textContent = "Criando conta...";

    try {
        const response = await fetch("/api/auth/register", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ name, email, password })
        });

        const data = await response.json();

        if (!response.ok) {
            message.textContent = data.error || "Erro ao criar conta.";
            return;
        }

        localStorage.setItem("catalogpro_token", data.token);

        window.location.href = "/";
    } catch (error) {
        message.textContent = "Não foi possível conectar ao servidor.";
    }
});
