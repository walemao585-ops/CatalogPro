
const form = document.getElementById("resetPasswordForm");
const message = document.getElementById("message");
const button = document.getElementById("submitButton");

const params = new URLSearchParams(window.location.search);
const resetToken = params.get("token");

if (!resetToken) {
    form.style.display = "none";
    message.style.color = "#f87171";
    message.textContent = "Link de recuperação inválido ou incompleto.";
}

form.addEventListener("submit", async (event) => {
    event.preventDefault();

    const password = document.getElementById("password").value;
    const confirmPassword = document.getElementById("confirmPassword").value;

    if (password.length < 8) {
        message.style.color = "#f87171";
        message.textContent = "A senha precisa ter pelo menos 8 caracteres.";
        return;
    }

    if (password !== confirmPassword) {
        message.style.color = "#f87171";
        message.textContent = "As senhas não coincidem.";
        return;
    }

    button.disabled = true;
    button.textContent = "Alterando...";
    message.textContent = "";

    try {
        const response = await fetch("/api/auth/reset-password", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                token: resetToken,
                password
            })
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || "Não foi possível alterar a senha.");
        }

        message.style.color = "#36d399";
        message.textContent = data.message;

        form.reset();
        form.style.display = "none";

    } catch (error) {
        message.style.color = "#f87171";
        message.textContent = error.message;

    } finally {
        button.disabled = false;
        button.textContent = "Alterar senha";
    }
});
