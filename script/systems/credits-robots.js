import { recolorPosterPixels } from "./poster-theme.js";

const ROBOT_SHEETS = {
    claude: "assets/team/robot-claude-fight.png",
    openai: "assets/team/robot-openai-fight.png",
};

function impactMarkup(robot) {
    const particles = [[-2, -2], [0, -3], [2, -2], [-2, 2], [0, 3], [2, 2]];
    return `<span class="credits-robot-impact credits-robot-impact-${robot}">
        <span class="credits-robot-impact-star"></span>
        ${particles.map(([x, y]) => `<i style="--particle-x:${x};--particle-y:${y}"></i>`).join("")}
    </span>`;
}

export function robotsMarkup() {
    return `
        <div class="credits-robots-scene" aria-hidden="true">
            <canvas class="credits-robots-matte"></canvas>
            ${Object.entries(ROBOT_SHEETS).map(([robot, src]) => `
                <img class="credits-robot-preload" data-robot="${robot}" src="${src}"
                     width="1536" height="1024" alt="" hidden decoding="async">
            `).join("")}
            <div class="credits-robots-stage">
                <div class="credits-robots-arena">
                    <span class="credits-robot credits-robot-claude"><span class="credits-robot-sprite"></span></span>
                    <span class="credits-robot credits-robot-openai"><span class="credits-robot-sprite"></span></span>
                    ${impactMarkup("claude")}
                    ${impactMarkup("openai")}
                </div>
            </div>
        </div>
    `;
}

function robotRegion(x, y, portrait) {
    if (portrait) {
        if (y < .291 || y > .563) return false;
        // The upper and left edges follow the shared, diagonal aircraft panel.
        const left = .57 - Math.max(0, y - .33) * (.105 / .233);
        const top = .33 - Math.max(0, x - .57) * (.039 / .43);
        return x >= left && y >= top;
    }
    if (y < .58 || y > .97) return false;
    // Keep the entire muzzle/whiskers, then curve back in beyond the forelegs.
    const left = y < .72 ? .725
        : y <= .86 ? .7355
        : y < .89 ? .7355 - (y - .86) * (.0185 / .03) : .717;
    return x >= left;
}

function histogramMedian(histogram, count) {
    let accumulated = 0;
    for (let value = 0; value < 256; value += 1) {
        accumulated += histogram[value];
        if (accumulated >= Math.ceil(count / 2)) return value;
    }
    return 0;
}

function fillMissingMedians(values, fallback) {
    const known = [];
    for (let index = 0; index < values.length / 3; index += 1) {
        if (Number.isFinite(values[index * 3])) known.push(index);
    }
    let next = 0;
    for (let index = 0; index < values.length / 3; index += 1) {
        if (Number.isFinite(values[index * 3])) continue;
        while (next < known.length && known[next] < index) next += 1;
        const before = known[next - 1];
        const after = known[next];
        const nearest = before === undefined ? after : after === undefined ? before
            : index - before <= after - index ? before : after;
        for (let channel = 0; channel < 3; channel += 1) {
            values[index * 3 + channel] = nearest === undefined ? fallback[channel] : values[nearest * 3 + channel];
        }
    }
}

function reconstructBackground(source, mask, width, height) {
    const rows = new Float32Array(height * 3).fill(NaN);
    const columns = new Float32Array(width * 3).fill(NaN);
    const histograms = Array.from({ length: 3 }, () => new Uint32Array(256));
    const overallHistograms = Array.from({ length: 3 }, () => new Uint32Array(256));
    let total = 0;
    const sample = (pixel, recordOverall) => {
        if (mask[pixel]) return false;
        const offset = pixel * 4;
        const red = source.data[offset];
        const green = source.data[offset + 1];
        const blue = source.data[offset + 2];
        // Exposed wine/grid pixels, excluding orange robots, skin and borders.
        if (red <= 3 || red >= 150 || green >= red * .3 || blue >= red * .3 || Math.abs(green - blue) >= 8) return false;
        for (let channel = 0; channel < 3; channel += 1) {
            const value = source.data[offset + channel];
            histograms[channel][value] += 1;
            if (recordOverall) overallHistograms[channel][value] += 1;
        }
        return true;
    };
    for (let y = 0; y < height; y += 1) {
        histograms.forEach(histogram => histogram.fill(0));
        let count = 0;
        for (let x = 0; x < width; x += 1) if (sample(y * width + x, true)) count += 1;
        total += count;
        if (count) for (let channel = 0; channel < 3; channel += 1) rows[y * 3 + channel] = histogramMedian(histograms[channel], count);
    }
    if (!total) return false;
    const overall = overallHistograms.map(histogram => histogramMedian(histogram, total));
    for (let x = 0; x < width; x += 1) {
        histograms.forEach(histogram => histogram.fill(0));
        let count = 0;
        for (let y = 0; y < height; y += 1) if (sample(y * width + x, false)) count += 1;
        if (count) for (let channel = 0; channel < 3; channel += 1) columns[x * 3 + channel] = histogramMedian(histograms[channel], count);
    }
    fillMissingMedians(rows, overall);
    fillMissingMedians(columns, overall);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const pixel = y * width + x;
            const offset = pixel * 4;
            for (let channel = 0; channel < 3; channel += 1) {
                source.data[offset + channel] = mask[pixel]
                    ? Math.max(0, Math.min(255, rows[y * 3 + channel] + columns[x * 3 + channel] - overall[channel])) : 0;
            }
            source.data[offset + 3] = mask[pixel];
        }
    }
    return true;
}

function buildRobotMatte(image) {
    const imageWidth = image.naturalWidth;
    const imageHeight = image.naturalHeight;
    const portrait = imageHeight > imageWidth;
    // Capture only the robots plus a narrow margin of exposed background.
    const left = Math.floor(imageWidth * (portrait ? .445 : .70));
    const top = Math.floor(imageHeight * (portrait ? .275 : .55));
    const width = imageWidth - left;
    const height = Math.ceil(imageHeight * (portrait ? .575 : 1)) - top;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(image, left, top, width, height, 0, 0, width, height);
    const source = context.getImageData(0, 0, width, height);
    const mask = new Uint8Array(width * height);

    for (let y = 0; y < height; y += 1) {
        // Filling each row between colored robot pixels also removes the black
        // faces/limb outlines, without masking a rectangular piece of scenery.
        let first = width;
        let last = -1;
        for (let x = 0; x < width; x += 1) {
            if (!robotRegion((x + left) / imageWidth, (y + top) / imageHeight, portrait)) continue;
            const offset = (y * width + x) * 4;
            const red = source.data[offset];
            const green = source.data[offset + 1];
            const blue = source.data[offset + 2];
            const darkRedBackground = red > green * 1.7 && red > blue * 1.7 && green + blue < red * .28;
            if (Math.max(red, green, blue) < 26 || darkRedBackground) continue;
            first = Math.min(first, x);
            last = x;
        }
        if (last < 0) continue;
        // A few source pixels of padding cover the original pixel-art outline.
        for (let yy = Math.max(0, y - 3); yy <= Math.min(height - 1, y + 3); yy += 1) {
            for (let x = Math.max(0, first - 3); x <= Math.min(width - 1, last + 3); x += 1) {
                if (!robotRegion((x + left) / imageWidth, (yy + top) / imageHeight, portrait)) continue;
                mask[yy * width + x] = 255;
            }
        }
    }
    if (!reconstructBackground(source, mask, width, height)) return null;
    return { source, left: left / imageWidth, top: top / imageHeight,
        width: width / imageWidth, height: height / imageHeight };
}

/** Keep the original illustrated panel until both animation sheets are usable. */
export function mountRobots(overlay, signal) {
    const images = [...overlay.querySelectorAll(".credits-robot-preload")];
    const poster = overlay.querySelector(".credits-poster-image");
    const matte = overlay.querySelector(".credits-robots-matte");
    overlay.classList.remove("is-robots-ready");
    if (images.length !== 2 || !poster || !matte || signal?.aborted) return () => {};
    const context = matte.getContext("2d");
    if (!context) return () => {};

    const failed = new Set();
    const listeners = [];
    let active = true;
    let matteReady = false;
    let source;
    let output;
    let lastColor;
    const update = () => {
        if (!active || signal?.aborted) return;
        overlay.classList.toggle("is-robots-ready", matteReady && failed.size === 0
            && images.every(image => image.complete && image.naturalWidth > 0 && image.naturalHeight > 0));
    };
    const drawMatte = () => {
        if (!active || signal?.aborted || !source) return false;
        const color = getComputedStyle(document.documentElement).getPropertyValue("--primary-color").trim() || "#ff2020";
        if (color === lastColor) return true;
        recolorPosterPixels(source.data, color, output.data);
        context.putImageData(output, 0, 0);
        lastColor = color;
        return true;
    };
    const loadMatte = () => {
        if (!active || signal?.aborted) return;
        matteReady = false;
        source = undefined;
        output = undefined;
        lastColor = undefined;
        update();
        if (!poster.complete || !poster.naturalWidth || !poster.naturalHeight) return;
        try {
            const result = buildRobotMatte(poster);
            if (!result) return;
            source = result.source;
            matte.width = source.width;
            matte.height = source.height;
            matte.style.left = `${result.left * 100}%`;
            matte.style.top = `${result.top * 100}%`;
            matte.style.width = `${result.width * 100}%`;
            matte.style.height = `${result.height * 100}%`;
            output = context.createImageData(source.width, source.height);
            matteReady = drawMatte();
        } catch {
            // Tainted/unavailable canvas: retain the complete original illustration.
        }
        update();
    };
    const cleanup = () => {
        active = false;
        overlay.classList.remove("is-robots-ready");
        listeners.forEach(([image, loaded, errored]) => {
            image.removeEventListener("load", loaded);
            image.removeEventListener("error", errored);
        });
        poster.removeEventListener("load", loadMatte);
        themeObserver.disconnect();
        source = undefined;
        output = undefined;
        signal?.removeEventListener("abort", cleanup);
    };
    const themeObserver = new MutationObserver(() => {
        try { drawMatte(); }
        catch { matteReady = false; update(); }
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    images.forEach(image => {
        const loaded = () => { failed.delete(image); update(); };
        const errored = () => { failed.add(image); update(); };
        image.addEventListener("load", loaded);
        image.addEventListener("error", errored);
        listeners.push([image, loaded, errored]);
    });
    poster.addEventListener("load", loadMatte);
    signal?.addEventListener("abort", cleanup, { once: true });
    loadMatte(); // Also handles the poster and both sheets being cached.
    return cleanup;
}
