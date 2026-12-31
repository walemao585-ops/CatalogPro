
const form = document.getElementById("forgotPasswordForm");
const message = document.getElementById("message");
const button = document.getElementById("submitButton");

form.addEventListener("submit", async (event) => {
    event.preventDefault();

    button.disabled = true;
    button.textContent = "Enviando...";
    message.textContent = "";

    try {
        const response = await fetch("/api/auth/forgot-password", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                email: document.getElementById("email").value.trim()
            })
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || "Não foi possível enviar a solicitação.");
        }

        message.style.color = "#36d399";
        message.textContent = data.message;

    } catch (error) {
        message.style.color = "#f87171";
        message.textContent = error.message;

    } finally {
        button.disabled = false;
        button.textContent = "Enviar link de recuperação";
    }
});
