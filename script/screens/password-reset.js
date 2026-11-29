import { logout, resetPassword } from "../systems/auth.js";
import { t } from "../systems/language.js";
import { setButtonLoading } from "../systems/loading.js";
import { setRoute } from "../systems/router.js";

export function loadPasswordReset(token, { onBack, onLogin }) {
    const app = document.getElementById("app");
    app.innerHTML = `
        <main class="login-overlay">
            <section class="login-card" aria-labelledby="password-reset-title">
                <h2 id="password-reset-title">${t("password_reset_title")}</h2>
                <p id="password-reset-intro">${t("password_reset_intro")}</p>
                <form class="login-form" id="password-reset-form">
                    <label>
                        <input type="password" name="password" autocomplete="new-password" required minlength="8"
                            maxlength="72" placeholder="${t("password")}" aria-label="${t("password")}">
                    </label>
                    <label>
                        <input type="password" name="confirmation" autocomplete="new-password" required minlength="8"
                            maxlength="72" placeholder="${t("password_reset_confirm")}" aria-label="${t("password_reset_confirm")}">
                    </label>
                    <button class="menu_button" type="submit">${t("password_reset_submit")}</button>
                </form>
                <small class="field-feedback password-recovery-feedback" role="status"></small>
                <button class="forgot-password-button" id="back-from-password-reset" type="button">${t("back")}</button>
            </section>
        </main>
    `;

    const form = app.querySelector("#password-reset-form");
    const password = form.elements.namedItem("password");
    const confirmation = form.elements.namedItem("confirmation");
    const submit = form.querySelector('[type="submit"]');
    const status = app.querySelector('[role="status"]');
    const back = app.querySelector("#back-from-password-reset");
    const intro = app.querySelector("#password-reset-intro");
    let completed = false;

    back.addEventListener("click", () => (completed ? onLogin : onBack)());

    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
        form.classList.add("hidden");
        intro.classList.add("hidden");
        status.textContent = t("password_reset_invalid");
        back.focus();
        return;
    }
    password.focus();

    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (submit.disabled) return;
        if (password.value !== confirmation.value) {
            status.textContent = t("password_reset_mismatch");
            confirmation.focus();
            return;
        }
        if (new TextEncoder().encode(password.value).length > 72) {
            status.textContent = t("password_reset_password_length");
            password.focus();
            return;
        }

        status.textContent = "";
        back.disabled = true;
        setButtonLoading(submit, true);
        try {
            await resetPassword(token, password.value);
            await logout().catch(() => {});
            setRoute(null);
            completed = true;
            form.reset();
            form.classList.add("hidden");
            intro.classList.add("hidden");
            status.textContent = t("password_reset_success");
            back.textContent = t("enter");
        } catch (error) {
            const keys = {
                INVALID_PASSWORD_RESET_TOKEN: "password_reset_invalid",
                PASSWORD_RECOVERY_UNAVAILABLE: "password_recovery_unavailable",
                ROUTE_NOT_FOUND: "password_recovery_unavailable",
                RATE_LIMIT_EXCEEDED: "password_recovery_rate_limit"
            };
            status.textContent = t(keys[error.code] ?? "password_recovery_error");
        } finally {
            setButtonLoading(submit, false);
            back.disabled = false;
            if (completed) back.focus();
        }
    });
}
