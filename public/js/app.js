function renderAdminDashboard(data) {
    const stats = data.stats || {};

    adminClients = data.clients || [];

    setAdminText("adminTotalClients", stats.total_clients ?? 0);
    setAdminText("adminOnlineUsers", stats.online_users ?? 0);
    setAdminText("adminActiveSubscriptions", stats.active_subscriptions ?? 0);
    setAdminText("adminPendingSubscriptions", stats.pending_subscriptions ?? 0);
    setAdminText("adminExpiredSubscriptions", stats.expired_subscriptions ?? 0);

    const revenue = Number(stats.monthly_revenue || 0);

    setAdminText(
        "adminMonthlyRevenue",
        revenue.toLocaleString("pt-BR", {
            style: "currency",
            currency: "BRL"
        })
    );

    renderAdminClients();
    renderAdminExpiring();

    const activityContainer = document.getElementById("adminRecentActivity");

    if (activityContainer) {
        activityContainer.innerHTML = "";

        const activities = data.activities || [];

        if (activities.length === 0) {
            activityContainer.textContent = "Nenhuma atividade registrada.";
        } else {
            activities.forEach(activity => {
                const item = document.createElement("article");
                item.className = "admin-activity-item";

                const name = document.createElement("strong");
                name.textContent = activity.name || activity.email || "Cliente";

                const description = document.createElement("p");
                description.textContent = activity.description || "Atividade registrada";

                const date = document.createElement("small");
                date.textContent = formatAdminDate(activity.activity_date);

                item.append(name, description, date);
                activityContainer.appendChild(item);
            });
        }
    }
}
