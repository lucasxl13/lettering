import { t } from "../systems/language.js";
import { registerModal } from "../systems/modal.js";
import { recolorPosterPixels } from "../systems/poster-theme.js";
import { aircraftMarkup, mountAircraft } from "../systems/credits-aircraft.js";
import { lampMarkup, updateLamp, clearLamp } from "../systems/credits-lamp.js";
import { detailsMarkup, updateDetails, clearDetails } from "../systems/credits-details.js";
import { wheelMarkup, updateWheel, clearWheel } from "../systems/credits-wheel.js";
import { composeCreditsPoster, capybaraCutPath } from "../systems/credits-layout.js";

const CAST = [
    { id: "pedro", name: "Pedro Bigai" },
    { id: "arua", name: "Aruã Rorato" },
    { id: "bianca", name: "Bianca Signorete" },
    { id: "joao", name: "João Carlos Batistela" },
    { id: "lucas", name: "Lucas Hatz" }
];

const particles = count => Array.from({ length: count }, (_, index) => `<i style="--i:${index}"></i>`).join("");

function followPosterTheme(overlay, signal) {
    const image = overlay.querySelector(".credits-poster-image");
    const canvas = overlay.querySelector(".credits-poster-canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });

    let source;
    let output;
    let lastColor;
    let frame;

    const draw = () => {
        frame = undefined;
        if (signal.aborted || !source || !context) return;
        const color = getComputedStyle(document.documentElement)
            .getPropertyValue("--primary-color").trim() || "#ff2020";
        if (color === lastColor) return;

        recolorPosterPixels(source.data, color, output.data);
        context.putImageData(output, 0, 0);
        canvas.hidden = false;
        lastColor = color;
    };

    const load = () => {
        if (signal.aborted || !image.complete || !image.naturalWidth) return;
        // A picture can load again after a viewport change. Always capture the
        // newly selected source instead of reusing pixels from the old layout.
        source = undefined;
        output = undefined;
        lastColor = undefined;
        canvas.hidden = true;
        overlay.classList.add("is-poster-ready");
        if (!context) return; // Keep the original artwork when canvas is unavailable.

        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        try {
            context.drawImage(image, 0, 0);
            const original = context.getImageData(0, 0, canvas.width, canvas.height);
            updateLamp(overlay, original);
            updateDetails(overlay, original);
            updateWheel(overlay, original);
            source = composeCreditsPoster(context, original);
            output = context.createImageData(canvas.width, canvas.height);
            draw();
        } catch {
            // An unreadable image still works as the original poster.
            source = undefined;
            output = undefined;
            canvas.hidden = true;
        }
    };

    const themeObserver = new MutationObserver(() => {
        if (frame === undefined) frame = requestAnimationFrame(draw);
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    image.addEventListener("load", load, { signal });
    if (image.complete) load();

    signal.addEventListener("abort", () => {
        themeObserver.disconnect();
        if (frame !== undefined) cancelAnimationFrame(frame);
        source = undefined;
        output = undefined;
        clearLamp(overlay);
        clearDetails(overlay);
        clearWheel(overlay);
    }, { once: true });
}

export function openCredits() {
    if (document.querySelector(".credits-overlay")) return;

    const previousFocus = document.activeElement;
    const overlay = document.createElement("div");
    overlay.className = "credits-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", t("credits"));
    overlay.innerHTML = `
        <figure class="credits-poster">
            <picture class="credits-poster-picture">
                <source media="(max-aspect-ratio: 1/1)" srcset="assets/team/lettering-credits-portrait.png">
                <img class="credits-poster-image" src="assets/team/lettering-credits-landscape.png"
                     width="1672" height="941" alt="${t("credits_poster_alt")}">
            </picture>
            <canvas class="credits-poster-canvas" hidden aria-hidden="true"></canvas>
            <svg class="credits-cap-frame credits-cap-frame-landscape" viewBox="0 0 1672 941" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                <path d="M0 365H1672M0 533H1672M598 533L431 941M1080 533L929 941${capybaraCutPath("landscape")}"/>
            </svg>
            <svg class="credits-cap-frame credits-cap-frame-portrait" viewBox="0 0 941 1672" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                <path d="M0 938H941M0 1066H941${capybaraCutPath("portrait")}"/>
            </svg>
            ${aircraftMarkup()}
            <div class="credits-effects" aria-hidden="true">
                <span class="credits-logo-glow"></span>
                ${lampMarkup()}
                ${detailsMarkup()}
                ${wheelMarkup()}
                <span class="credits-candle-glow credits-candle-left">${particles(3)}</span>
                <span class="credits-candle-glow credits-candle-right">${particles(3)}</span>
                <span class="credits-smoke credits-smoke-fiesta">${particles(10)}</span>
                <span class="credits-spark-emitter credits-sparks-bike">${particles(56)}</span>
                <span class="credits-spark-emitter credits-sparks-robots">${particles(18)}</span>
            </div>
            <figcaption class="credits-poster-caption">
                <ol class="credits-names" aria-label="${t("credits_development")}">
                    ${CAST.map((member, index) => `
                        <li class="credits-name credits-name-${member.id}" style="--i:${index}"><span>${member.id === "joao" ? 'João Carlos<br class="credits-name-mobile-break"> Batistela' : member.name}</span></li>
                    `).join("")}
                </ol>
                <div class="credits-friends" style="--i:5">
                    <span class="credits-friends-title">${t("credits_friends")}</span>
                    <span class="credits-friends-names">Claude · ChatGPT</span>
                </div>
            </figcaption>
        </figure>
        <button type="button" class="credits-close" aria-label="${t("back")}"><span aria-hidden="true">←</span></button>
    `;
    document.body.appendChild(overlay);

    const modal = registerModal(overlay, "credits");
    const close = overlay.querySelector(".credits-close");
    close.addEventListener("click", modal.close, { signal: modal.signal });
    const syncAnimationState = () => overlay.classList.toggle("is-paused", document.hidden);
    document.addEventListener("visibilitychange", syncAnimationState, { signal: modal.signal });
    syncAnimationState();
    modal.signal.addEventListener("abort", () => {
        if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    }, { once: true });
    overlay.addEventListener("keydown", event => {
        if (event.key !== "Tab") return;
        event.preventDefault();
        close.focus({ preventScroll: true });
    }, { signal: modal.signal });

    followPosterTheme(overlay, modal.signal);
    mountAircraft(overlay, modal.signal);
    close.focus({ preventScroll: true });
}
