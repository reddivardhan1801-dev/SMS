// Configure the versioned web app URL before publishing.
const SMS_API_URL = "https://script.google.com/macros/s/AKfycbwtb_xE3-kEICxokgGZpnlVLdCJt1wVEsEqeehrmW4Ch7HZ9V_vGe9yT0a4hBdpZXJD/exec";
/* Both pages accept exactly one canonical link on this HTTPS site. */
function smsCardFromUrl(raw,base) {
    try {
        const page = new URL("customer.html",base);
        if (page.protocol !== "https:" || page.username || page.password) return "";
        const prefix = page.href + "#card=";
        if (typeof raw !== "string" || !raw.startsWith(prefix)) return "";
        const card = raw.slice(prefix.length);
        return card.length === 80 && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/.test(card) ? card : "";
    } catch { return ""; }
}

