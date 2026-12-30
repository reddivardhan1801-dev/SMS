
/* =====================================================
   SMS - SMART MEMBERSHIP SYSTEM
   Main Admin Dashboard JavaScript
===================================================== */


/* =====================================================
   1. CONFIGURATION
===================================================== */

const DEFAULT_SETTINGS = {
    shopName: "My Shop",
    minimumPurchase: 100,
    requiredStamps: 5,
    rewardName: "Free Screen Guard",
    rewardDescription: "Collect 5 stamps and get a free screen guard!"
};


const SMS_ADMIN_PIN_KEY = "sms_admin_pin_session";
try { sessionStorage.removeItem(SMS_ADMIN_PIN_KEY); localStorage.removeItem(SMS_ADMIN_PIN_KEY); } catch {}
let shopSession = "";
let smsBackendReady = false;

async function smsApiPost(action, payload = {}) {
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(SMS_API_URL) || location.protocol !== "https:") throw new Error("Configure the secure shop endpoint first.");
    const response = await fetch(SMS_API_URL, {
        method: "POST", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        keepalive: action === "logout",
        body: JSON.stringify(action === "login" ? { action, adminPin: payload.adminPin, browserId: payload.browserId } : { ...payload, action, session: shopSession })
    });
    if (!response.ok) throw new Error(`Backend request failed (${response.status}).`);
    const data = await response.json();
    if (!data.ok) throw new Error(data.error || "Backend request failed.");
    if (action !== "logout") lastServerContact = Date.now();
    return data;
}

let lockTimer, lastServerContact = 0, lastInteraction = 0, signedInAt = 0;
const cardDownloads = new Set();
function clearDownloads() {
    for (const url of cardDownloads) URL.revokeObjectURL(url);
    cardDownloads.clear();
}
function lockShop() {
    if (shopSession) smsApiPost("logout").catch(() => {});
    smsBackendReady = false;
    clearTimeout(lockTimer);
    clearDownloads();
    shopSession = "";
    document.body.replaceChildren();
    location.reload();
}
function resetLock() {
    clearTimeout(lockTimer);
    if (!shopSession) return;
    const remaining = Math.min(lastInteraction + 600000, lastServerContact + 600000, signedInAt + 28800000) - Date.now();
    if (remaining <= 0) return lockShop();
    lockTimer = setTimeout(lockShop, remaining);

}
for (const event of ["pointerdown","keydown"]) document.addEventListener(event, () => { lastInteraction = Date.now(); resetLock(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) resetLock(); });
window.addEventListener("pageshow", event => { if (event.persisted) lockShop(); });
window.addEventListener("pagehide", () => {
    clearDownloads();
    if (shopSession) smsApiPost("logout").catch(() => {});
    shopSession = "";
    smsBackendReady = false;
});
getElement("lock-shop").addEventListener("click", lockShop);

function requestAdminPin() {
    return new Promise(resolve => {
        const dialog = getElement("admin-login");
        const input = getElement("admin-secret");
        dialog.oncancel = event => event.preventDefault();
        getElement("unlock").onsubmit = event => {
            event.preventDefault();
            const adminPin = input.value;
            input.value = "";
            dialog.close();
            resolve(adminPin);
        };
        dialog.showModal();
        input.focus();
    });
}

async function withAdminAuth(task) {
    try { return await task(); }
    catch (error) {
        if (/Unauthorized admin request|Admin PIN is not configured/i.test(error.message)) {
            const message = shopSession ? "Session expired. Sign in again." : "Access denied. Check your shop PIN.";
            lockShop();
            window.alert(message);
        }
        throw error;
    }
}



/* =====================================================
   2. GLOBAL VARIABLES
===================================================== */

// Dashboard views are rebuilt once per accepted server snapshot.
// Keep the original row order for equal times, including the fifth-place tie.
function newestFirst(rows) {
    const keyed = rows.map(row => ({ row, time: new Date(row.createdAt).getTime() }));
    return keyed.sort((a, b) => b.time - a.time).map(entry => entry.row);
}

function recentFive(rows) {
    const best = [];
    for (const row of rows) {
        const time = new Date(row.createdAt).getTime();
        // Preserve the previous sort behavior for malformed legacy dates.
        if (Number.isNaN(time)) return newestFirst(rows).slice(0, 5);
        let i = best.length;
        while (i && best[i - 1].time < time) i--;
        if (i < 5) {
            best.splice(i, 0, { row, time });
            if (best.length > 5) best.pop();
        }
    }
    return best.map(entry => entry.row);
}

function rewardIndex(requests) {
    const latest = new Map();
    const times = new Map();
    const invalid = new Set();
    let pending = 0;
    for (const request of requests) {
        if (request.status === "pending") pending++;
        const token = request.customerToken;
        const time = new Date(request.createdAt).getTime();
        if (Number.isNaN(time)) invalid.add(token);
        if (!times.has(token) || time > times.get(token)) {
            times.set(token, time);
            latest.set(token, request);
        }
    }
    if (invalid.size) {
        const groups = new Map();
        for (const request of requests) {
            const token = request.customerToken;
            if (!invalid.has(token)) continue;
            if (!groups.has(token)) groups.set(token, []);
            groups.get(token).push(request);
        }
        for (const [token, group] of groups) latest.set(token, newestFirst(group)[0]);
    }
    return { latest, pending };
}

function dashboardViews(members, sales, history, requests) {
    let active = 0, stamps = 0, redeemed = 0;
    for (const member of members) {
        if (member.status === "active") active++;
        stamps += Number(member.stamps) || 0;
    }
    for (const event of history) {
        if (event.type === "Reward Redeemed" || event.type === "approveRedemption") redeemed++;
    }
    return {
        active, stamps, redeemed,
        recent: recentFive(members),
        sales: newestFirst(sales),
        history: newestFirst(history),
        rewards: rewardIndex(requests)
    };
}

let views = dashboardViews([], [], [], []);

let customers = [];
let transactions = [];
let purchases = [];
let redemptionRequests = [];
let settings = {};

let html5QrCode = null;
let scannedCard = "";
let currentCard = null;


/* =====================================================
   3. STORAGE FUNCTIONS
===================================================== */

async function loadData() {
    if (!shopSession) {
        const credentials = { adminPin: await requestAdminPin() };
        try { credentials.browserId = localStorage.getItem("sms_login_browser"); } catch {}
        const login = smsApiPost("login", credentials);
        credentials.adminPin = "";
        const result = await withAdminAuth(() => login);
        if (typeof result.session !== "string" || result.session.length !== 72) throw new Error("Check the shop backend version.");
        try { localStorage.setItem("sms_login_browser", result.browserId); } catch {}
        shopSession = result.session;
        lastInteraction = signedInAt = Date.now();
        resetLock();
    }
    await refreshAdminData();
}

let refreshSequence = 0;
async function refreshAdminData() {
    const sequence = ++refreshSequence;
    const data = await withAdminAuth(() => smsApiPost("getAdminData"));
    if (sequence !== refreshSequence) throw new Error("Refresh in progress. Check the dashboard.");
    customers = data.customers || [];
    const issues = data.issues || [];
    const balances = issues.length ? new Map(customers.map(c => [c.membershipId, c.stamps])) : null;
    const warning = getElement("ledger-warning");
    warning.hidden = !issues.length;
    setText("ledger-title", "Review stamp balances (" + issues.length + ")");
    getElement("ledger-list").replaceChildren(...issues.map(id => {
        const li = document.createElement("li");
        li.textContent = id + " · recorded balance " + balances.get(id);
        return li;
    }));
    transactions = data.transactions || [];
    purchases = data.purchases || [];
    redemptionRequests = data.redemptionRequests || [];
    views = dashboardViews(customers, purchases, transactions, redemptionRequests);
    settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
    smsBackendReady = true;
    resetLock();
    return data;
}

// Google Sheets is the source of truth; legacy save helpers no longer write localStorage.



/* =====================================================
   4. DOM ELEMENT HELPERS
===================================================== */

function getElement(id) {

    return document.getElementById(id);

}


function setText(id, value) {

    const element = getElement(id);

    if (element) {
        element.textContent = value;
    }

}


function escapeHTML(value) {

    return String(value ?? "").replace(
        /[&<>"']/g,
        character => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#039;"
        })[character]
    );

}


function formatCurrency(amount) {

    return new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency: "INR",
        maximumFractionDigits: 2
    }).format(Number(amount) || 0);

}


const dashboardDate = new Intl.DateTimeFormat("en-IN", {
    day: "2-digit", month: "short", year: "numeric"
});

function formatDate(date) {
    const parsed = new Date(date);
    return Number.isNaN(parsed.getTime()) ? "Invalid Date" : dashboardDate.format(parsed);
}


/* =====================================================
   5. NOTIFICATION SYSTEM
===================================================== */

let toastTimeout;

function showToast(message, type = "success") {

    const toast = getElement("toast");
    const toastMessage = getElement("toast-message");

    if (!toast || !toastMessage) return;

    toastMessage.textContent = message;

    toast.classList.remove(
        "show",
        "error",
        "warning"
    );

    if (type !== "success") {
        toast.classList.add(type);
    }

    toast.classList.add("show");

    clearTimeout(toastTimeout);

    toastTimeout = setTimeout(() => {

        toast.classList.remove("show");

    }, 3000);

}


/* =====================================================
   6. SIDEBAR NAVIGATION
===================================================== */

function initializeNavigation() {

    const navigationButtons = document.querySelectorAll(
        ".nav-item, [data-page]"
    );

    navigationButtons.forEach(button => {

        button.addEventListener("click", () => {

            const pageName = button.dataset.page;

            if (!pageName) return;

            navigateToPage(pageName);

        });

    });


    const menuToggle = getElement("menu-toggle");
    const sidebar = getElement("sidebar");

    if (menuToggle && sidebar) {

        menuToggle.addEventListener("click", () => {

            sidebar.classList.toggle("sidebar-open");

        });

    }

}


function navigateToPage(pageName) {

    const pages = document.querySelectorAll(".page");

    pages.forEach(page => {

        page.classList.remove("active");

    });


    const selectedPage = getElement(pageName);

    if (!selectedPage) return;

    selectedPage.classList.add("active");


    document.querySelectorAll(".nav-item").forEach(button => {

        button.classList.toggle(
            "active",
            button.dataset.page === pageName
        );

    });


    setText(
        "breadcrumb-page",
        pageName.charAt(0).toUpperCase() + pageName.slice(1)
    );


    const sidebar = getElement("sidebar");

    if (sidebar) {
        sidebar.classList.remove("sidebar-open");
    }


    refreshPageData(pageName);

}


function refreshPageData(pageName) {

    switch (pageName) {

        case "dashboard":
            updateDashboard();
            break;

        case "customers":
            renderCustomers();
            break;

        case "purchases":
            renderPurchases();
            updatePurchaseRules();
            break;

        case "rewards":
            renderRewards();
            break;

        case "transactions":
            renderTransactions();
            break;

        case "settings":
            loadSettingsForm();
            break;

    }

}


/* =====================================================
   7. MODAL MANAGEMENT
===================================================== */

function openModal(id) {

    const modal = getElement(id);

    if (modal) {
        modal.classList.add("active");
    }

}


function closeModal(id) {

    const modal = getElement(id);

    if (modal) {
        modal.classList.remove("active");
    }

}


function initializeModals() {

    getElement("add-customer-btn")?.addEventListener(
        "click",
        openCustomerModal
    );

    getElement("customers-add-btn")?.addEventListener(
        "click",
        openCustomerModal
    );

    getElement("close-customer-modal")?.addEventListener(
        "click",
        () => closeModal("customer-modal")
    );

    getElement("cancel-customer")?.addEventListener(
        "click",
        () => closeModal("customer-modal")
    );

    getElement("close-scanner-modal")?.addEventListener(
        "click",
        stopScanner
    );

    getElement("close-qr-modal")?.addEventListener(
        "click",
        () => closeModal("qr-modal")
    );


    document.querySelectorAll(".modal-overlay").forEach(modal => {

        modal.addEventListener("click", event => {

            if (event.target === modal) {

                if (modal.id === "scanner-modal") {
                    stopScanner();
                } else {
                    closeModal(modal.id);
                }

            }

        });

    });

}


function openCustomerModal() {

    getElement("customer-form")?.reset();

    openModal("customer-modal");

}


/* =====================================================
   8. CUSTOMER REGISTRATION
===================================================== */

function initializeCustomerForm() {

    const form = getElement("customer-form");

    if (!form) return;

    form.addEventListener("submit", async event => {

        event.preventDefault();

        const name = getElement("customer-full-name").value.trim();

        const phone = getElement("customer-phone").value.trim();

        if (!name || !phone) {

            showToast("Please enter customer details.", "error");

            return;

        }


        if (!/^[0-9]{10}$/.test(phone)) {

            showToast(
                "Enter a valid 10-digit phone number.",
                "error"
            );

            return;

        }


        try {
            const result = await withAdminAuth(() => smsApiPost("registerCustomer", { name, phone }));
            await refreshAdminData();
            closeModal("customer-modal");
            showToast("Customer registered successfully!");
            updateDashboard();
            renderCustomers();
            showCustomerQR(result.customer);
        } catch (error) {
            showToast(error.message || "Unable to register customer.", "error");
        }

    });

}


/* =====================================================
   9. CUSTOMER QR CODE GENERATION
===================================================== */

function getCustomerPageURL(customer) {

    const customerPage = new URL(
        "customer.html",
        window.location.href
    );

    customerPage.hash = "card=" + customer.card;

    return customerPage.href;

}


function showCustomerQR(customer) {

    currentCard = null;

    const qrContainer = getElement("customer-qr-code");

    if (!qrContainer) return;

    qrContainer.innerHTML = "";

    setText("qr-customer-name", customer.name);

    setText("qr-membership-id", customer.membershipId);


    const customerURL = getCustomerPageURL(customer);
    if (!smsCardFromUrl(customerURL,location.href)) {
        showToast("Use HTTPS and the signed SMS backend before issuing cards.", "error");
        return;
    }

    if (typeof QRCode === "undefined") {

        showToast("QR code library could not load.", "error");

        return;

    }


    // The pinned QRCode.js encoder exposes its module matrix on _oQRCode.
    // Render it ourselves to avoid fractional module edges and lost margins.
    const encoder = new QRCode(document.createElement("div"), {

        text: customerURL,

        width: 220,

        height: 220,

        colorDark: "#152238",

        colorLight: "#ffffff",

        correctLevel: QRCode.CorrectLevel.M

    });


    const matrix = encoder._oQRCode;
    if (!matrix?.getModuleCount || !matrix.isDark) {
        showToast("Unable to render this card. Please reload.", "error");
        return;
    }
    const count = matrix.getModuleCount();
    const unit = 3 * Math.floor(1000 / (3 * (count + 10)));
    const qr = document.createElement("canvas");
    qr.width = qr.height = (count + 10) * unit;
    const ctx = qr.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, qr.width, qr.height);
    ctx.fillStyle = "#000";
    for (let row = 0; row < count; row++) {
        for (let col = 0; col < count; col++) {
            if (matrix.isDark(row, col)) {
                ctx.fillRect((col + 5) * unit, (row + 5) * unit, unit, unit);
            }
        }
    }
    qr.style.width = "100%";
    qrContainer.style.padding = "0";
    qrContainer.style.gridTemplateColumns = "minmax(0, 1fr)";
    qrContainer.appendChild(qr);
    currentCard = {qr, name: customer.name, id: customer.membershipId, shop: settings.shopName};
    openModal("qr-modal");

}


function renderMembershipCard({qr, name, id, shop}) {
    const canvas = document.createElement("canvas");
    canvas.width = 1080;
    canvas.height = 1440;
    const ctx = canvas.getContext("2d");
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    // Fit long names without dropping any characters.
    function line(value, y, size, weight, color) {
        ctx.fillStyle = color;
        ctx.font = weight + " " + size + "px 'Segoe UI', Arial, sans-serif";
        ctx.fillText(String(value), 540, y, 976);
    }

    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const header = ctx.createLinearGradient(0, 0, 1080, 185);
    header.addColorStop(0, "#372897");
    header.addColorStop(1, "#6957e8");
    ctx.fillStyle = header;
    ctx.fillRect(0, 0, 1080, 186);
    line(shop, 71, 66, 700, "#fff");
    line("M E M B E R S H I P   C A R D", 143, 24, 600, "#eeeaff");

    // Keep the QR at its native pixel size, including five white modules per side.
    ctx.drawImage(qr, Math.round((1080 - qr.width) / 6) * 3, Math.round((1372 - qr.height) / 6) * 3);
    ctx.fillStyle = "#f3f1ff";
    ctx.fillRect(0, 1186, 1080, 254);
    line(name, 1263, 60, 700, "#20243a");
    line("Member ID   " + id, 1353, 39, 600, "#5141b8");
    return canvas;
}

function initializeQRDownload() {
    const button = getElement("download-qr-btn");
    if (!button) return;
    button.replaceChildren(Object.assign(document.createElement("i"), {
        className: "fa-solid fa-download"
    }), " Download membership card");
    button.addEventListener("click", () => {
        const card = currentCard;
        if (!card) return showToast("Open the current card first.", "error");
        renderMembershipCard(card).toBlob(blob => {
            if (!shopSession || currentCard !== card) return;
            if (!blob) return showToast("Unable to save the card.", "error");
            const link = document.createElement("a");
            link.href = URL.createObjectURL(blob);
            cardDownloads.add(link.href);
            link.download = String(card.id).replace(/[^a-z0-9_-]/gi, "_") + "-Card.png";
            link.click();
            setTimeout(() => { URL.revokeObjectURL(link.href); cardDownloads.delete(link.href); }, 5000);
        }, "image/png");
    });
}

/* =====================================================
   10. CUSTOMER TABLE
===================================================== */

function renderCustomers(searchTerm = "") {

    const table = getElement("customers-table");

    if (!table) return;

    const search = searchTerm.toLowerCase();

    const filteredCustomers = customers.filter(customer => {

        return (
            customer.name.toLowerCase().includes(search) ||
            customer.phone.includes(search) ||
            customer.membershipId.toLowerCase().includes(search)
        );

    });


    if (filteredCustomers.length === 0) {

        table.innerHTML = `
            <tr>
                <td colspan="6">No customers found.</td>
            </tr>
        `;

        return;

    }


    table.innerHTML = filteredCustomers.map(customer => {

        return `
            <tr>

                <td>
                    <div class="customer-name">
                        ${escapeHTML(customer.name)}
                    </div>
                </td>

                <td>${escapeHTML(customer.phone)}</td>

                <td>${escapeHTML(customer.membershipId)}</td>

                <td>
                    ${Number(customer.stamps) || 0}
                    / ${settings.requiredStamps}
                </td>

                <td>
                    <span class="status-badge ${
                        customer.status === "active"
                            ? "active"
                            : "blocked"
                    }">
                        ${escapeHTML(customer.status)}
                    </span>
                </td>

                <td>
                    <div class="action-buttons">

                        <button
                            type="button"
                            class="action-btn"
                            data-action="show-qr"
                            data-id="${escapeHTML(customer.id)}"
                            title="Show QR"
                        >
                            <i class="fa-solid fa-qrcode"></i>
                        </button>
                        <button type="button" class="action-btn" data-action="rotate" data-id="${escapeHTML(customer.id)}" title="Replace lost QR" aria-label="Replace lost QR">
                            <i class="fa-solid fa-rotate"></i>
                        </button>

                        <button
                            type="button"
                            class="action-btn"
                            data-action="toggle-status"
                            data-id="${escapeHTML(customer.id)}"
                            title="${customer.status === "active" ? "Block" : "Unblock"} customer" aria-label="${customer.status === "active" ? "Block" : "Unblock"} customer"
                        >
                            <i class="fa-solid ${customer.status === "active" ? "fa-ban" : "fa-unlock"}"></i>
                        </button>

                    </div>
                </td>

            </tr>
        `;

    }).join("");

}


function initializeCustomerSearch() {

    const searchInput = getElement("customer-search");

    if (!searchInput) return;

    searchInput.addEventListener("input", () => {

        renderCustomers(searchInput.value);

    });

}


function initializeCustomerActions() {
    getElement("customers-table")?.addEventListener("click", async event => {
        const button = event.target.closest("[data-action]");
        if (!button) return;
        const customer = customers.find(item => item.id === button.dataset.id);
        if (!customer) return;
        if (button.dataset.action === "show-qr") {
            if (customer.status !== "active") { showToast("This membership card is blocked.", "error"); return; }
            showCustomerQR(customer);
        }
        if (button.dataset.action === "rotate") {
            if (!confirm("Replace this QR? The old QR will stop working and pending requests will be cancelled.")) return;
            try {
                await withAdminAuth(()=>smsApiPost("rotateCard",{customerId:customer.id,oldToken:customer.token}));
                await refreshAdminData();
                renderCustomers(); renderRewards(); renderTransactions(); updateDashboard();
                const updated = customers.find(x=>x.id===customer.id);
                if (updated.status === "active") showCustomerQR(updated);
                else showToast("Old QR revoked. Unblock to issue the new card.");
            } catch(err) { showToast(err.message,"error"); }
        }
        if (button.dataset.action === "toggle-status") {
            try {
                await withAdminAuth(() => smsApiPost("toggleCustomerStatus", { customerId: customer.id, expectedStatus:customer.status }));
                await refreshAdminData();
                renderCustomers(); updateDashboard(); renderTransactions();
                const updated = customers.find(item => item.id === customer.id);
                showToast(`Customer membership ${updated?.status || "updated"}.`);
            } catch (error) { showToast(error.message || "Unable to update membership.", "error"); }
        }
    });
}


/* =====================================================
   11. DASHBOARD STATISTICS
===================================================== */

function updateDashboard() {

    setText("total-customers", views.active);

    setText("total-purchases", purchases.length);

    setText("total-stamps", views.stamps);

    setText("total-rewards", views.redeemed);


    setText(
        "dashboard-reward-name",
        settings.rewardName
    );

    setText(
        "dashboard-required-stamps",
        settings.requiredStamps
    );


    renderRecentCustomers();

}


function renderRecentCustomers() {

    const table = getElement("recent-customers-table");

    if (!table) return;

    const recentCustomers = views.recent;


    if (recentCustomers.length === 0) {

        table.innerHTML = `
            <tr>
                <td colspan="4">No customers registered yet.</td>
            </tr>
        `;

        return;

    }


    table.innerHTML = recentCustomers.map(customer => {

        return `
            <tr>

                <td>${escapeHTML(customer.name)}</td>

                <td>${escapeHTML(customer.membershipId)}</td>

                <td>
                    ${Number(customer.stamps) || 0}
                    / ${settings.requiredStamps}
                </td>

                <td>
                    <span class="status-badge ${escapeHTML(customer.status)}">
                        ${escapeHTML(customer.status)}
                    </span>
                </td>

            </tr>
        `;

    }).join("");

}


/* =====================================================
   12. PURCHASE FORM
===================================================== */

function initializePurchaseForm() {

    getElement("purchase-customer").addEventListener("input", () => { scannedCard = ""; });
    const form = getElement("purchase-form");

    if (!form) return;

    form.addEventListener("submit", async event => {

        event.preventDefault();

        const membershipId = getElement(
            "purchase-customer"
        ).value.trim();

        const product = getElement(
            "purchase-product"
        ).value.trim();

        const amount = Number(
            getElement("purchase-amount").value
        );


        const customer = customers.find(
            item => item.membershipId.toLowerCase() ===
                membershipId.toLowerCase()
        );


        if (!customer) {

            showToast("Customer membership not found.", "error");

            return;

        }


        if (customer.status !== "active") {

            showToast("This customer card is blocked.", "error");

            return;

        }


        if (!product || amount <= 0 || !Number.isFinite(amount)) {

            showToast("Enter valid purchase details.", "error");

            return;

        }


        if (amount < Number(settings.minimumPurchase)) {

            showToast(
                `Minimum qualifying purchase is ${formatCurrency(settings.minimumPurchase)}.`,
                "warning"
            );

            return;

        }


        if (
            Number(customer.stamps) >= Number(settings.requiredStamps)
        ) {

            showToast(
                "This customer has an unredeemed reward. Redeem it first.",
                "warning"
            );

            return;

        }


        try {
            await recordPurchase(customer, product, amount);
            scannedCard = "";
            form.reset();
        } catch (error) {
            showToast(error.message || "Unable to record purchase.", "error");
        }

    });

}


/* =====================================================
   13. RECORD PURCHASE AND AWARD STAMP
===================================================== */

async function recordPurchase(customer, product, amount) {
    const result = await withAdminAuth(() => smsApiPost("recordPurchase", {
        card: scannedCard || customer.card, membershipId: customer.membershipId, product, amount, receipt:getElement("purchase-receipt").value.trim()
    }));
    await refreshAdminData();
    showToast(result.duplicate ? "Already recorded. No extra stamp awarded." : Number(result.customer.stamps) >= Number(settings.requiredStamps)
        ? `${result.customer.name} unlocked a reward!`
        : "Purchase recorded and stamp awarded!");
    updateDashboard(); renderCustomers(); renderPurchases(); renderRewards(); renderTransactions();
}


/* =====================================================
   14. PURCHASE TABLE
===================================================== */

function renderPurchases() {

    const table = getElement("purchases-table");

    if (!table) return;

    const recentPurchases = views.sales;


    if (recentPurchases.length === 0) {

        table.innerHTML = `
            <tr>
                <td colspan="6">No purchases recorded yet.</td>
            </tr>
        `;

        return;

    }


    table.innerHTML = recentPurchases.map(purchase => {

        return `
            <tr>

                <td>${escapeHTML(purchase.customerName)}</td>

                <td>${escapeHTML(String(purchase.id).startsWith("BILL-") ? purchase.id.slice(5) : "Legacy")}</td>
                <td>${escapeHTML(purchase.product)}</td>

                <td>${formatCurrency(purchase.amount)}</td>

                <td>${formatDate(purchase.createdAt)}</td>

                <td>
                    <span class="status-badge active">
                        +1 Stamp
                    </span>
                </td>

            </tr>
        `;

    }).join("");

}


function updatePurchaseRules() {

    setText(
        "purchase-minimum",
        formatCurrency(settings.minimumPurchase)
    );

    setText(
        "purchase-required-stamps",
        settings.requiredStamps
    );

    setText(
        "purchase-reward-name",
        settings.rewardName
    );

}


/* =====================================================
   15. QR SCANNER
===================================================== */

function initializeScannerButtons() {

    getElement("scan-qr-btn")?.addEventListener(
        "click",
        startScanner
    );

    getElement("purchase-scan-btn")?.addEventListener(
        "click",
        startScanner
    );

}


async function startScanner() {

    if (typeof Html5Qrcode === "undefined") {

        showToast("QR scanner library could not load.", "error");

        return;

    }


    openModal("scanner-modal");

    setText("scanner-result", "");


    try {

        html5QrCode = new Html5Qrcode("qr-reader");

        await html5QrCode.start(

            { facingMode: "environment" },

            {
                fps: 10,
                qrbox: {
                    width: 250,
                    height: 250
                }
            },

            onQRCodeScanned,

            () => {}

        );

    } catch (error) {



        showToast(
            "Unable to access camera. Check camera permissions.",
            "error"
        );

        closeModal("scanner-modal");

    }

}


async function stopScanner() {

    if (html5QrCode) {

        try {

            if (html5QrCode.isScanning) {
                await html5QrCode.stop();
            }

            html5QrCode.clear();

        } catch (error) {



        }

        html5QrCode = null;

    }

    closeModal("scanner-modal");

}


async function onQRCodeScanned(decodedText) {

    await stopScanner();

    scannedCard = "";
    getElement("purchase-customer").value = "";
    const card = smsCardFromUrl(decodedText,window.location.href);
    if (card) {
        try { await refreshAdminData(); }
        catch { showToast("Cannot verify this card right now.", "error"); return; }
    }
    const customer = card && customers.find(item => item.card === card);
    if (!customer) {

        showToast("Invalid or unrecognized QR code.", "error");

        return;

    }


    if (customer.status !== "active") {

        showToast("This customer membership is blocked.", "error");

        return;

    }


    scannedCard = card;
    getElement("purchase-customer").value =
        customer.membershipId;

    navigateToPage("purchases");

    showToast(
        `Customer found: ${customer.name}`
    );

}


/* =====================================================
   16. REWARD MANAGEMENT
===================================================== */

function getCustomerRewardStatus(customer) {

    const stamps = Number(customer.stamps) || 0;

    if (stamps >= settings.requiredStamps) {
        return "Unlocked";
    }

    return "Locked";

}


function renderRewards() {

    const table = getElement("rewards-table");

    if (!table) return;

    const unlockedCustomers = customers.filter(customer =>
        customer.status === "active" &&
        getCustomerRewardStatus(customer) === "Unlocked" &&
        !customer.rewardRedeemed
    );

    const redeemedCount = views.redeemed;

    setText("unlocked-rewards", unlockedCustomers.length);
    setText("redeemed-rewards", redeemedCount);

    if (customers.length === 0) {
        table.innerHTML = `
            <tr>
                <td colspan="5">No customers registered yet.</td>
            </tr>
        `;
        return;
    }

    table.innerHTML = customers.map(customer => {

        const unlocked =
            getCustomerRewardStatus(customer) === "Unlocked" &&
            !customer.rewardRedeemed;

        const blocked = customer.status !== "active";

        const request = views.rewards.latest.get(customer.token);

        let status = blocked
            ? "Blocked"
            : customer.rewardRedeemed
                ? "Redeemed"
                : request?.status === "pending"
                    ? "Request Pending"
                    : request?.status === "rejected"
                        ? "Request Rejected"
                        : unlocked
                            ? "Unlocked"
                            : "Locked";

        let actions = "-";

        if (!blocked && request?.status === "pending") {
            actions = `
                <div class="reward-action-group">
                    <button type="button" class="primary-btn small-btn"
                        data-action="approve-redemption"
                        data-request-id="${escapeHTML(request.id)}">
                        Approve
                    </button>
                    <button type="button" class="secondary-btn small-btn"
                        data-action="reject-redemption"
                        data-request-id="${escapeHTML(request.id)}">
                        Reject
                    </button>
                </div>
            `;
        } else if (unlocked && !blocked) {
            actions = `<span class="info-note">Waiting for customer request</span>`;
        }

        return `
            <tr>
                <td>${escapeHTML(customer.name)}</td>
                <td>${escapeHTML(customer.membershipId)}</td>
                <td>${escapeHTML(settings.rewardName)}</td>
                <td>
                    <span class="status-badge ${
                        status === "Unlocked" || status === "Request Pending"
                            ? "active" : "inactive"
                    }">${escapeHTML(status)}</span>
                </td>
                <td>${actions}</td>
            </tr>
        `;

    }).join("");

    // Keep the pending count available for future dashboard use.
    const pendingCountElement = getElement("pending-redemptions");
    if (pendingCountElement) {
        pendingCountElement.textContent = views.rewards.pending;
    }
}


function initializeRewardActions() {
    getElement("refresh-rewards").addEventListener("click", async event => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
            await refreshAdminData();
            renderRewards();
            updateDashboard();
        } catch (error) { showToast(error.message, "error"); }
        finally { button.disabled = false; }
    });
    const table = getElement("rewards-table");
    if (!table) return;
    table.addEventListener("click", async event => {
        const button = event.target.closest("[data-action]");
        if (!button) return;
        const action = button.dataset.action;
        const request = redemptionRequests.find(item => item.id === button.dataset.requestId);
        if (!request || request.status !== "pending") return;
        const customer = customers.find(item => item.token === request.customerToken);
        if (!customer || customer.status !== "active") { showToast("The customer membership could not be verified.", "error"); return; }
        if (action !== "approve-redemption" && action !== "reject-redemption") return;
        const confirmed = window.confirm(action === "approve-redemption"
            ? `Verify ${customer.name} in person. Approve ${request.rewardName || settings.rewardName}? Hand over only after a new approval succeeds.`
            : `Reject the redemption request from ${customer.name}?`);
        if (!confirmed) return;
        try {
            await withAdminAuth(() => smsApiPost(action === "approve-redemption" ? "approveRedemption" : "rejectRedemption", action === "approve-redemption" ? { requestId: request.id, identityChecked: true } : { requestId: request.id }));
            await refreshAdminData();
            updateDashboard(); renderRewards(); renderCustomers(); renderTransactions();
            showToast(action === "approve-redemption" ? "Redemption approved successfully!" : "Redemption request rejected.", action === "approve-redemption" ? "success" : "error");
        } catch (error) { showToast(error.message || "Unable to update redemption.", "error"); }
    });
}


/* =====================================================
   17. TRANSACTION MANAGEMENT
===================================================== */

function renderTransactions() {

    const table = getElement("transactions-table");

    if (!table) return;

    const sortedTransactions = views.history;


    if (sortedTransactions.length === 0) {

        table.innerHTML = `
            <tr>
                <td colspan="5">No transactions recorded yet.</td>
            </tr>
        `;

        return;

    }


    table.innerHTML = sortedTransactions.map(transaction => {

        return `
            <tr>

                <td>${escapeHTML(transaction.id)}</td>

                <td>${escapeHTML(transaction.customerName)}</td>

                <td>${escapeHTML(transaction.type)}</td>

                <td>${escapeHTML(transaction.details)}</td>

                <td>${formatDate(transaction.createdAt)}</td>

            </tr>
        `;

    }).join("");

}


/* =====================================================
   18. LOYALTY SETTINGS
===================================================== */

function loadSettingsForm() {

    setText("sidebar-shop-name", settings.shopName);

    const shopName = getElement("setting-shop-name");

    const minimumPurchase = getElement(
        "setting-minimum-purchase"
    );

    const requiredStamps = getElement(
        "setting-required-stamps"
    );

    const rewardName = getElement(
        "setting-reward-name"
    );

    const rewardDescription = getElement(
        "setting-reward-description"
    );


    if (shopName) {
        shopName.value = settings.shopName;
    }

    if (minimumPurchase) {
        minimumPurchase.value = settings.minimumPurchase;
    }

    if (requiredStamps) {
        requiredStamps.value = settings.requiredStamps;
    }

    if (rewardName) {
        rewardName.value = settings.rewardName;
    }

    if (rewardDescription) {
        rewardDescription.value = settings.rewardDescription;
    }

}


function initializeSettingsForm() {

    const form = getElement("settings-form");

    if (!form) return;

    form.addEventListener("submit", async event => {

        event.preventDefault();


        const shopName = getElement(
            "setting-shop-name"
        ).value.trim();

        const minimumPurchase = Number(
            getElement("setting-minimum-purchase").value
        );

        const requiredStamps = Number(
            getElement("setting-required-stamps").value
        );

        const rewardName = getElement(
            "setting-reward-name"
        ).value.trim();

        const rewardDescription = getElement(
            "setting-reward-description"
        ).value.trim();


        if (
            !shopName ||
            !rewardName ||
            !Number.isFinite(minimumPurchase) ||
            minimumPurchase < 0 ||
            !Number.isInteger(requiredStamps) ||
            requiredStamps < 1
        ) {

            showToast("Please enter valid loyalty settings.", "error");

            return;

        }


        settings = {

            shopName,

            minimumPurchase,

            requiredStamps,

            rewardName,

            rewardDescription:
                rewardDescription ||
                "Collect stamps to unlock your reward."

        };


        try {
            await withAdminAuth(() => smsApiPost("saveSettings", { settings: nextSettings }));
            await refreshAdminData();
        } catch (error) {
            showToast(error.message || "Unable to save settings.", "error");
            return;
        }

        loadSettingsForm();

        updateDashboard();

        updatePurchaseRules();

        renderCustomers();

        renderRewards();

        showToast("Loyalty settings saved successfully!");

    });

}


/* =====================================================
   19. CURRENT DATE
===================================================== */

function displayCurrentDate() {

    const dateElement = getElement("current-date");

    if (!dateElement) return;

    dateElement.textContent = new Date().toLocaleDateString(
        "en-IN",
        {
            weekday: "long",
            day: "numeric",
            month: "long",
            year: "numeric"
        }
    );

}


/* =====================================================
   20. INITIALIZE APPLICATION
===================================================== */

async function initializeApp() {

    try {
        await loadData();
    } catch (error) {

        showToast(error.message || "Could not connect to SMS backend.", "error");
        if (!shopSession) setTimeout(lockShop, 3500);
        return;
    }

    initializeNavigation();

    initializeModals();

    initializeCustomerForm();

    initializeCustomerSearch();

    initializeCustomerActions();

    initializePurchaseForm();

    initializeScannerButtons();

    initializeQRDownload();

    initializeRewardActions();

    initializeSettingsForm();

    displayCurrentDate();

    loadSettingsForm();

    updateDashboard();

    renderCustomers();

    renderPurchases();

    renderRewards();

    renderTransactions();

    updatePurchaseRules();



}


/* =====================================================
   21. START APPLICATION
===================================================== */

window.addEventListener("focus", async () => {
    if (!smsBackendReady) return;
    try {
        await refreshAdminData();
        updateDashboard(); renderCustomers(); renderPurchases(); renderRewards(); renderTransactions();
    } catch { showToast("Refresh failed. Reload before continuing.", "error"); }
});


document.addEventListener(
    "DOMContentLoaded",
    initializeApp
);

