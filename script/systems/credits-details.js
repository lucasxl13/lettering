const DETAILS_LAYOUTS = {
    landscape: {
        hazards: [
            { left: .134, right: .144, top: .317, bottom: .340 },
            // Match the circular indicator beside the grille, not the amber
            // strip at the outer edge of the same headlight.
            { left: 420 / 1672, right: 443 / 1672, top: 298 / 941, bottom: 321 / 941 }
        ],
        nose: { x: .730, y: .793 }
    },
    portrait: {
        hazards: [
            { left: .195, right: .215, top: .212, bottom: .228 },
            { left: 373 / 941, right: 400 / 941, top: 351 / 1672, bottom: 380 / 1672 }
        ],
        nose: { x: .590, y: .862 }
    }
};

function largestAmberComponent(source, roi) {
    const { width, height, data } = source;
    const left = Math.max(0, Math.floor(roi.left * width));
    const top = Math.max(0, Math.floor(roi.top * height));
    const right = Math.min(width, Math.ceil(roi.right * width));
    const bottom = Math.min(height, Math.ceil(roi.bottom * height));
    const columns = right - left;
    const rows = bottom - top;
    const visited = new Uint8Array(columns * rows);
    const queue = new Int32Array(visited.length);
    const globalPixel = local => (top + Math.floor(local / columns)) * width + left + local % columns;
    const isAmber = local => {
        const offset = globalPixel(local) * 4;
        const r = data[offset], g = data[offset + 1], b = data[offset + 2];
        return data[offset + 3] > 0 && r > 180 && g >= 60 && g < 215 && b < 125 && r > g * 1.1;
    };
    let largest = [];

    for (let start = 0; start < visited.length; start += 1) {
        if (visited[start] || !isAmber(start)) continue;
        let head = 0;
        let tail = 1;
        visited[start] = 1;
        queue[0] = start;
        while (head < tail) {
            const current = queue[head++];
            const x = current % columns, y = Math.floor(current / columns);
            for (let dy = -1; dy <= 1; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                    if ((!dx && !dy) || x + dx < 0 || x + dx >= columns || y + dy < 0 || y + dy >= rows) continue;
                    const next = current + dy * columns + dx;
                    if (visited[next] || !isAmber(next)) continue;
                    visited[next] = 1;
                    queue[tail++] = next;
                }
            }
        }
        if (tail > largest.length) largest = Array.from(queue.subarray(0, tail), globalPixel);
    }
    return largest;
}

/** Select only each connected amber indicator lens; source pixels stay unchanged. */
export function createHazardMask(source) {
    const { width, height, data } = source ?? {};
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
        || data?.length !== width * height * 4) {
        throw new TypeError("Hazard source must contain a complete RGBA image");
    }
    const layout = DETAILS_LAYOUTS[width >= height ? "landscape" : "portrait"];
    const result = { width, height, data: new Uint8ClampedArray(data.length), lights: [], pixelCount: 0 };
    for (const roi of layout.hazards) {
        const pixels = largestAmberComponent(source, roi);
        if (!pixels.length) continue;
        let xTotal = 0, yTotal = 0, minX = width, minY = height, maxX = 0, maxY = 0;
        for (const pixel of pixels) {
            const x = pixel % width, y = Math.floor(pixel / width);
            xTotal += x;
            yTotal += y;
            minX = Math.min(minX, x);
            maxX = Math.max(maxX, x);
            minY = Math.min(minY, y);
            maxY = Math.max(maxY, y);
        }
        const centerX = xTotal / pixels.length, centerY = yTotal / pixels.length;
        const lightWidth = maxX - minX + 1, lightHeight = maxY - minY + 1;
        for (const pixel of pixels) {
            const x = pixel % width, y = Math.floor(pixel / width);
            const distance = Math.hypot((x - centerX) / (lightWidth / 2), (y - centerY) / (lightHeight / 2));
            const heat = Math.max(0, Math.min(1, (1.1 - distance) / .65));
            const offset = pixel * 4;
            result.data[offset] = 255;
            result.data[offset + 1] = Math.round(168 + heat * 52);
            result.data[offset + 2] = Math.round(22 + heat * 88);
            result.data[offset + 3] = data[offset + 3];
        }
        result.lights.push({
            x: centerX / width, y: centerY / height, width: lightWidth / width, height: lightHeight / height,
            bounds: { x: minX, y: minY, width: lightWidth, height: lightHeight }, pixelCount: pixels.length
        });
        result.pixelCount += pixels.length;
    }
    return result;
}

export function detailsMarkup() {
    return `<div class="credits-details" aria-hidden="true" hidden>
        <canvas class="credits-hazard-mask" hidden></canvas>
        <span class="credits-hazard-halo" hidden></span>
        <span class="credits-hazard-halo" hidden></span>
        <span class="credits-butterfly-flight">
            <span class="credits-butterfly">
                <svg viewBox="0 0 16 12" shape-rendering="crispEdges" focusable="false">
                    <g class="credits-butterfly-wing credits-butterfly-wing-left">
                        <path d="M7 4H5V2H2V3H1V6H2V9H5V8H7Z" fill="#6c4a10"/>
                        <path d="M6 4H4V3H2V6H3V8H5V7H7V5H6Z" fill="#ffe354"/>
                        <path d="M3 3H4V5H3ZM3 6H5V7H3Z" fill="#fff4a6"/>
                    </g>
                    <g class="credits-butterfly-wing credits-butterfly-wing-right">
                        <path d="M9 4H11V2H14V3H15V6H14V9H11V8H9Z" fill="#6c4a10"/>
                        <path d="M10 4H12V3H14V6H13V8H11V7H9V5H10Z" fill="#ffd135"/>
                        <path d="M12 3H13V5H12ZM11 6H13V7H11Z" fill="#fff1a0"/>
                    </g>
                    <path d="M7 3H9V10H7ZM6 1H7V3H6ZM9 1H10V3H9Z" fill="#5c3b13"/>
                </svg>
            </span>
        </span>
    </div>`;
}

export function clearDetails(overlay) {
    const effects = overlay.querySelector(".credits-details");
    if (!effects) return;
    effects.hidden = true;
    const canvas = effects.querySelector(".credits-hazard-mask");
    canvas.hidden = true;
    canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    effects.querySelectorAll(".credits-hazard-halo").forEach(halo => { halo.hidden = true; });
}

export function updateDetails(overlay, originalImageData) {
    const effects = overlay.querySelector(".credits-details");
    if (!effects || !originalImageData) return clearDetails(overlay);
    const layout = DETAILS_LAYOUTS[originalImageData.width >= originalImageData.height ? "landscape" : "portrait"];
    const values = {
        "--nose-left": layout.nose.x,
        "--nose-top": layout.nose.y
    };
    for (const [property, value] of Object.entries(values)) effects.style.setProperty(property, `${value * 100}%`);

    const canvas = effects.querySelector(".credits-hazard-mask");
    const context = canvas.getContext("2d");
    const mask = createHazardMask(originalImageData);
    effects.querySelectorAll(".credits-hazard-halo").forEach((halo, index) => {
        const light = mask.lights[index];
        halo.hidden = !light || !context;
        if (!light) return;
        halo.style.left = `${light.x * 100}%`;
        halo.style.top = `${light.y * 100}%`;
        halo.style.width = `${light.width * 2.8 * 100}%`;
        halo.style.height = `${light.height * 2.8 * 100}%`;
    });
    if (context && mask.pixelCount) {
        canvas.width = mask.width;
        canvas.height = mask.height;
        const pixels = context.createImageData(mask.width, mask.height);
        pixels.data.set(mask.data);
        context.putImageData(pixels, 0, 0);
        canvas.hidden = false;
    } else {
        canvas.hidden = true;
    }
    effects.hidden = false;
    return { lights: mask.lights, pixelCount: mask.pixelCount, nose: layout.nose };
}
