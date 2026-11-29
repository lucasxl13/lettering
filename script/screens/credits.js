import { t } from "../systems/language.js";
import { registerModal } from "../systems/modal.js";
import { playEffect } from "../systems/audio-player.js";

// "word" é o que cai no tabuleiro (máximo de BOARD_COLUMNS letras).
// "photo": coloque a imagem em assets/team/ e informe o caminho aqui. Sem foto, aparece a silhueta.
const CAST = [
    { id: "arua", word: "ARUÃ", name: "Aruã Rorato Penteado", photo: null },
    { id: "bianca", word: "BIANCA", name: "Bianca Signorette", photo: null },
    { id: "joao", word: "JOÃO", name: "João Carlos Batistela de Mello", photo: null },
    { id: "lucas", word: "LUCAS", name: "Lucas Hatz Cardoso", photo: null },
    { id: "pedro", word: "PEDRO", name: "Pedro Henrique Oliveira Bigai", photo: null },
    { id: "claude", word: "CLAUDE", name: "Claude", ai: "Anthropic", photo: "assets/team/claude-logo.svg" },
    { id: "codex", word: "CODEX", name: "Codex", ai: "OpenAI", photo: "assets/team/openai-logo.svg" }
];

const BOARD_COLUMNS = 7;
// Mesmos tempos da animação credits-fall em style/credits.css.
const DROP_STEP = 170;
const DROP_TIME = 420;
const HOLD_TIME = 3200;

// Mesmas fontes registradas em assets/audio/LICENSES.md.
const AUDIO_CREDITS = [
    { work: "Empacotatron", author: "Fupi", url: "https://opengameart.org/content/empacotatron", kind: "credits_music" },
    { work: "Interface Sounds", author: "Kenney", url: "https://kenney.nl/assets/interface-sounds", kind: "credits_sfx" }
];

const tiles = word => Array.from(word)
    .map((letter, index) => `<span class="credits-tile" style="--i:${index}">${letter}</span>`).join("");

const rain = () => Array.from("LETTERINGWORDS", (letter, index) => `
    <span style="--x:${(index * 37) % 100}%; --delay:-${(index * 1.7) % 11}s; --time:${9 + (index % 5) * 2}s">${letter}</span>
`).join("");

// Silhueta pixelada para quem ainda não mandou foto.
const SILHOUETTE = `
    <svg viewBox="0 0 16 16" shape-rendering="crispEdges" fill="currentColor">
        <path d="M6 3h4v1h1v4h-1v1H6V8H5V4h1zM4 11h8v1h1v1h1v3H2v-3h1v-1h1z"/>
    </svg>`;

// A cor e o acabamento de cada moldura ficam em style/credits.css (.frame-<id>).
const portrait = member => `
    <span class="credits-frame frame-${member.id}" aria-hidden="true">
        <span class="credits-photo">
            ${member.photo ? `<img src="${member.photo}" alt="">` : SILHOUETTE}
        </span>
    </span>`;

export function openCredits() {
    if (document.querySelector(".credits-overlay")) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const overlay = document.createElement("div");
    overlay.className = "credits-overlay";
    overlay.innerHTML = `
        <div class="credits-rain" aria-hidden="true">${rain()}</div>
        <section class="credits-panel" role="dialog" aria-modal="true" aria-labelledby="credits-title">
            <h2 id="credits-title" class="credits-title" aria-label="${t("credits")}">
                <span aria-hidden="true">${tiles(t("credits").toUpperCase())}</span>
            </h2>
            <div class="credits-body"></div>
            <div class="credits-actions">
                <button type="button" class="credits-button credits-close">${t("back")}</button>
                <button type="button" class="credits-button credits-skip"></button>
                <button type="button" class="credits-button is-primary credits-next">${t("credits_next")}</button>
            </div>
        </section>
    `;
    document.body.appendChild(overlay);

    const modal = registerModal(overlay, "credits");
    const body = overlay.querySelector(".credits-body");
    const skip = overlay.querySelector(".credits-skip");
    const next = overlay.querySelector(".credits-next");
    let timers = [];
    let current = 0;
    let finished = false;

    const clearTimers = () => {
        timers.forEach(clearTimeout);
        timers = [];
    };
    const later = (fn, ms) => timers.push(setTimeout(fn, ms));
    modal.signal.addEventListener("abort", clearTimers);

    const showMember = index => {
        clearTimers();
        current = index;
        finished = false;
        const member = CAST[index];
        const letters = Array.from(member.word);
        const firstColumn = Math.floor((BOARD_COLUMNS - letters.length) / 2) + 1;

        body.innerHTML = `
            <ol class="credits-progress" aria-hidden="true">
                ${CAST.map((_, step) => `<li class="${step < index ? "is-done" : step === index ? "is-current" : ""}"></li>`).join("")}
            </ol>
            <div class="credits-stage">
                <div class="credits-board${member.ai ? " is-ai" : ""}" aria-hidden="true"
                     style="--columns:${BOARD_COLUMNS}">
                    ${letters.map((letter, position) => `
                        <span class="credits-tile is-falling" style="grid-column:${firstColumn + position}; --i:${position}">${letter}</span>
                    `).join("")}
                    <strong class="credits-found">${t("credits_word_found")} +${letters.length * 100}</strong>
                </div>
                <div class="credits-card" aria-live="polite">
                    ${portrait(member)}
                    ${member.ai ? `<span class="credits-badge">${t("credits_ai_guest")} · ${member.ai}</span>` : ""}
                    <h3>${member.name}</h3>
                    <p>${t(`credits_line_${member.id}`)}</p>
                </div>
            </div>
        `;
        skip.textContent = t("credits_skip");
        next.hidden = false;

        const board = body.querySelector(".credits-board");
        const card = body.querySelector(".credits-card");
        const reveal = () => {
            board.classList.add("is-found");
            card.classList.add("is-visible");
        };

        // Sem animação, a pessoa avança no próprio ritmo.
        if (reducedMotion) {
            reveal();
            return;
        }

        const landed = (letters.length - 1) * DROP_STEP + DROP_TIME;
        letters.forEach((_, position) => later(() => playEffect("drop", .35), position * DROP_STEP + DROP_TIME * .7));
        later(() => {
            reveal();
            playEffect("word", .5);
        }, landed + 120);
        later(advance, landed + HOLD_TIME);
    };

    const showFinale = () => {
        clearTimers();
        finished = true;
        body.innerHTML = `
            <p class="credits-intro">${t("credits_description")}</p>
            <h3 class="credits-heading">${t("credits_development")}</h3>
            <ul class="credits-roster">
                ${CAST.map((member, index) => `
                    <li style="--i:${index}">
                        ${portrait(member)}
                        <span>${member.name}${member.ai ? ` <small>${t("credits_ai_guest")}</small>` : ""}</span>
                    </li>
                `).join("")}
            </ul>
            <h3 class="credits-heading">${t("credits_audio")}</h3>
            <ul class="credits-audio">
                ${AUDIO_CREDITS.map(item => `
                    <li>
                        <a href="${item.url}" target="_blank" rel="noopener noreferrer">${item.work}</a>
                        — ${item.author} <small>(${t(item.kind)}, CC0)</small>
                    </li>
                `).join("")}
                <li>${t("credits_original_audio")}</li>
            </ul>
            <p class="credits-thanks">${t("credits_thanks")}</p>
        `;
        skip.textContent = t("credits_replay");
        next.hidden = true;
        overlay.querySelector(".credits-close").focus({ preventScroll: true });
        playEffect("victory", .45);
    };

    function advance() {
        if (current < CAST.length - 1) showMember(current + 1);
        else showFinale();
    }

    overlay.querySelector(".credits-close").addEventListener("click", modal.close);
    next.addEventListener("click", advance);
    skip.addEventListener("click", () => {
        if (finished) showMember(0);
        else showFinale();
    });
    body.addEventListener("click", event => {
        if (!finished && event.target.closest(".credits-board")) advance();
    });

    showMember(0);
    next.focus({ preventScroll: true });
}
