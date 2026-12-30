// Check anonymous access without a PIN, signed link or database write.
(async function checkStaging() {
    const status = document.getElementById("stage-check");
    try {
        const response = await fetch(SMS_API_URL, {
            method: "POST", credentials: "omit", cache: "no-store",
            referrerPolicy: "no-referrer", signal: AbortSignal.timeout(25000),
            headers: {"Content-Type":"text/plain;charset=utf-8"},
            body: JSON.stringify({action:"getCustomer",card:""})
        });
        const result = await response.json();
        if (!response.ok || result.ok !== false || !result.error?.startsWith("Unable to complete request")) throw Error();
        status.textContent = "Staging API connected · Sign-in required";
        status.style.color = "#116b50";
    } catch {
        status.textContent = "Connection unconfirmed. Reload to retry.";
        status.style.color = "#ab3619";
    }
})();
