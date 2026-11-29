const SPRITE_SOURCE = "assets/team/bianca-aircraft-sprite.png";

export function aircraftMarkup() {
    const blades = [0, 120, 240].map(angle => `
        <g transform="rotate(${angle} 50 50)">
            <path d="M47 40 Q39 25 45 6 L50 2 L55 5 Q59 24 53 40 Z"
                  fill="#353039" stroke="#151017" stroke-width="2" />
            <path d="M45 6 L50 2 L55 5 L56 14 L43 14 Z" fill="#dfaa45" />
        </g>
    `).join("");
    return `
        <div class="credits-aircraft-scene" aria-hidden="true">
            <div class="credits-aircraft-float">
                <div class="credits-aircraft-body">
                    <img class="credits-aircraft-sprite" src="${SPRITE_SOURCE}" alt=""
                         width="1536" height="1024" decoding="async" draggable="false">
                    <span class="credits-aircraft-propeller">
                        <svg viewBox="0 0 100 100" preserveAspectRatio="none" focusable="false">
                            <g class="credits-aircraft-rotor">${blades}</g>
                        </svg>
                    </span>
                </div>
            </div>
            <svg class="credits-aircraft-frame credits-aircraft-frame-landscape"
                 viewBox="0 0 1000 1000" preserveAspectRatio="none" focusable="false">
                <polyline points="716,0 616,422 798,436 1000,387" />
            </svg>
            <svg class="credits-aircraft-frame credits-aircraft-frame-portrait"
                 viewBox="0 0 1000 1000" preserveAspectRatio="none" focusable="false">
                <polyline points="0,252 496,328 573,342.5 465,564 0,564" />
            </svg>
        </div>
    `;
}

/** Reveal the replacement panel only after the transparent sprite is usable. */
export function mountAircraft(overlay, signal) {
    const image = overlay.querySelector(".credits-aircraft-sprite");
    overlay.classList.remove("is-aircraft-ready");
    if (!image || signal?.aborted) return () => {};

    let active = true;
    const reveal = () => {
        if (!active || signal?.aborted) return;
        overlay.classList.toggle("is-aircraft-ready",
            image.complete && image.naturalWidth > 0 && image.naturalHeight > 0);
    };
    const hide = () => overlay.classList.remove("is-aircraft-ready");
    const cleanup = () => {
        active = false;
        hide();
        image.removeEventListener("load", reveal);
        image.removeEventListener("error", hide);
        signal?.removeEventListener("abort", cleanup);
    };
    image.addEventListener("load", reveal);
    image.addEventListener("error", hide);
    signal?.addEventListener("abort", cleanup, { once: true });
    reveal(); // Cached sprites may have completed before the listeners were added.
    return cleanup;
}
