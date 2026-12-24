const token = localStorage.getItem("catalogpro_token");

if (!token) {
    window.location.href = "/login.html";
}

async function loadAdminDashboard() {
    const message = document.getElementById("adminMessage");
    const table = document.getElementById("clientsTable");

    message.textContent = "Carregando dados...";

    try {
        const response = await fetch("/api/admin/dashboard", {
            headers: {
                Authorization: `Bearer ${token}`
            }
        });

        const data = await response.json();

        if (response.status === 401) {
            localStorage.removeItem("catalogpro_token");
            window.location.href = "/login.html";
            return;
        }

        if (response.status === 403) {
            message.textContent = "Acesso permitido somente ao administrador.";
            return;
        }

        if (!response.ok) {
            throw new Error(data.error || "Erro ao carregar painel.");
        }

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

            const formatDate = value => {
                if (!value) return "—";

                return new Date(value).toLocaleDateString("pt-BR");
            };

            const values = [
                client.name,
                client.email,
                client.plan || "—",
                status,
                client.days_remaining === null
                    ? "—"
                    : `${client.days_remaining} dias`,
                formatDate(client.expires_at)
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

document.getElementById("refreshButton")
    .addEventListener("click", loadAdminDashboard);

loadAdminDashboard();