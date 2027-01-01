
const token = localStorage.getItem("catalogpro_token");

if (!token) {
    window.location.href = "/login.html";
}

async function adminRequest(url, options = {}) {
    const response = await fetch(url, {
        ...options,
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            ...(options.headers || {})
        }
    });

    const data = await response.json();

    if (response.status === 401) {
        localStorage.removeItem("catalogpro_token");
        window.location.href = "/login.html";
        throw new Error("Sessão expirada.");
    }

    if (response.status === 403) {
        throw new Error("Acesso permitido somente ao administrador.");
    }

    if (!response.ok) {
        throw new Error(data.error || "Erro na solicitação.");
    }

    return data;
}

function formatDate(value) {
    if (!value) return "—";

    return new Date(value).toLocaleString("pt-BR");
}

// ======================================
// DASHBOARD
// ======================================

async function loadAdminDashboard() {
    const message = document.getElementById("adminMessage");
    const table = document.getElementById("clientsTable");

    message.textContent = "Carregando dados...";

    try {
        const data = await adminRequest("/api/admin/dashboard");

        document.getElementById("totalClients").textContent =
            data.stats.total_clients;

        document.getElementById("activeSubscriptions").textContent =
            data.stats.active_subscriptions;

        document.getElementById("pendingSubscriptions").textContent =
            data.stats.pending_subscriptions;

        document.getElementById("expiredSubscriptions").textContent =
            data.stats.expired_subscriptions;

        table.innerHTML = "";

        if (data.clients.length === 0) {
            table.innerHTML = `
                <tr>
                    <td colspan="6">Nenhum cliente cadastrado.</td>
                </tr>
            `;
        }

        data.clients.forEach(client => {
            const row = document.createElement("tr");

            const status = client.subscription_status || "Sem assinatura";

            let statusClass = "status-pending";

            if (status === "active" && client.days_remaining > 0) {
                statusClass = "status-active";
            } else if (
                status === "active" ||
                status === "expired"
            ) {
                statusClass = "status-expired";
            }

            const values = [
                client.name,
                client.email,
                client.plan || "—",
                status,
                client.days_remaining === null
                    ? "—"
                    : `${client.days_remaining} dias`,
                client.expires_at
                    ? new Date(client.expires_at).toLocaleDateString("pt-BR")
                    : "—"
            ];

            values.forEach((value, index) => {
                const cell = document.createElement("td");

                if (index === 3) {
                    const badge = document.createElement("span");
                    badge.className = `admin-status ${statusClass}`;
                    badge.textContent = value;
                    cell.appendChild(badge);
                } else {
                    cell.textContent = value;
                }

                row.appendChild(cell);
            });

            table.appendChild(row);
        });

        message.textContent = "Dados atualizados com sucesso!";

    } catch (error) {
        console.error(error);
        message.textContent = error.message;
    }
}

// ======================================
// SOLICITAÇÕES DE RECUPERAÇÃO
// ======================================

async function loadRecoveryRequests() {
    const table = document.getElementById("recoveryTable");

    table.innerHTML = `
        <tr><td colspan="5">Carregando solicitações...</td></tr>
    `;

    try {
        const data = await adminRequest(
            "/api/admin/recovery-requests"
        );

        table.innerHTML = "";

        if (!data.requests || data.requests.length === 0) {
            table.innerHTML = `
                <tr>
                    <td colspan="5">Nenhuma solicitação recebida.</td>
                </tr>
            `;
            return;
        }

        data.requests.forEach(request => {
            const row = document.createElement("tr");

            const nameCell = document.createElement("td");
            nameCell.textContent = request.user_name || "Conta não localizada";

            const emailCell = document.createElement("td");
            emailCell.textContent = request.email;

            const dateCell = document.createElement("td");
            dateCell.textContent = formatDate(request.created_at);

            const statusCell = document.createElement("td");
            const badge = document.createElement("span");

            badge.className = "admin-status";

            if (request.status === "pending") {
                badge.classList.add("status-pending");
                badge.textContent = "Pendente";
            } else if (request.status === "approved") {
                badge.classList.add("status-active");
                badge.textContent = "Aprovada";
            } else {
                badge.classList.add("status-expired");
                badge.textContent = "Recusada";
            }

            statusCell.appendChild(badge);

            const actionsCell = document.createElement("td");
            const actions = document.createElement("div");
            actions.className = "recovery-actions";

            if (request.status === "pending") {
                const approveButton = document.createElement("button");
                approveButton.className = "admin-button approve-button";
                approveButton.textContent = "Aprovar";
                approveButton.addEventListener("click", () => {
                    approveRecoveryRequest(request.id);
                });

                const rejectButton = document.createElement("button");
                rejectButton.className = "admin-button reject-button";
                rejectButton.textContent = "Recusar";
                rejectButton.addEventListener("click", () => {
                    rejectRecoveryRequest(request.id);
                });

                actions.append(approveButton, rejectButton);
            } else {
                actions.textContent = "Analisada";
            }

            actionsCell.appendChild(actions);

            row.append(
                nameCell,
                emailCell,
                dateCell,
                statusCell,
                actionsCell
            );

            table.appendChild(row);
        });

    } catch (error) {
        console.error(error);

        table.innerHTML = `
            <tr>
                <td colspan="5">${escapeHtml(error.message)}</td>
            </tr>
        `;
    }
}

// ======================================
// APROVAR SOLICITAÇÃO
// ======================================

async function approveRecoveryRequest(id) {
    const confirmed = confirm(
        "Você verificou a identidade do cliente e confirmou que ele é o titular da conta?"
    );

    if (!confirmed) return;

    try {
        const data = await adminRequest(
            `/api/admin/recovery-requests/${encodeURIComponent(id)}/approve`,
            { method: "POST" }
        );

        const linkBox = document.getElementById("recoveryLinkBox");
        const linkInput = document.getElementById("recoveryLink");

        linkInput.value = data.resetLink;

        document.getElementById("recoveryRecipient").textContent =
            `Destinatário cadastrado: ${data.recipient}. Link válido por ${data.expiresInMinutes} minutos.`;

        linkBox.style.display = "block";

        await loadRecoveryRequests();

        alert(
            "Solicitação aprovada. Copie o link e envie manualmente ao cliente."
        );

    } catch (error) {
        alert(error.message);
    }
}

// ======================================
// RECUSAR SOLICITAÇÃO
// ======================================

async function rejectRecoveryRequest(id) {
    const confirmed = confirm(
        "Tem certeza de que deseja recusar esta solicitação?"
    );

    if (!confirmed) return;

    try {
        await adminRequest(
            `/api/admin/recovery-requests/${encodeURIComponent(id)}/reject`,
            { method: "POST" }
        );

        await loadRecoveryRequests();

        alert("Solicitação recusada.");

    } catch (error) {
        alert(error.message);
    }
}

// ======================================
// COPIAR LINK
// ======================================

document.getElementById("copyRecoveryLink")
    .addEventListener("click", async () => {
        const link = document.getElementById("recoveryLink").value;

        if (!link) return;

        try {
            await navigator.clipboard.writeText(link);
            alert("Link copiado com sucesso!");
        } catch {
            const input = document.getElementById("recoveryLink");
            input.select();
            document.execCommand("copy");
            alert("Link copiado!");
        }
    });

// ======================================
// SEGURANÇA DE TEXTO
// ======================================

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[character]);
}

// ======================================
// ATUALIZAR PAINEL
// ======================================

async function refreshAdmin() {
    await Promise.all([
        loadAdminDashboard(),
        loadRecoveryRequests()
    ]);
}

document.getElementById("refreshButton")
    .addEventListener("click", refreshAdmin);

refreshAdmin();
