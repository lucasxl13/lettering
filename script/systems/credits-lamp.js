const LAMP_ROIS = {
    landscape: { left: .44, right: .54, top: .575, bottom: .655 },
    portrait: { left: .77, right: .90, top: .65, bottom: .705 }
};

// The probe meets the exposed wire here, below the lit lens itself.
const WIRE_CONTACTS = {
    landscape: { x: 845 / 1672, y: 605 / 941 },
    portrait: { x: 803 / 941, y: 1159 / 1672 }
};

/**
 * Build a new RGBA mask without changing the original poster pixels.
 * roi uses normalized { left, right, top, bottom } coordinates; tests can pass
 * the full image as { left: 0, right: 1, top: 0, bottom: 1 }.
 * Only the largest connected warm light is selected. White interiors may join
 * it inside its yellow outline, so nearby chrome and outside whites stay out.
 */
export function createLampMask(source, roi = LAMP_ROIS[source?.width >= source?.height ? "landscape" : "portrait"]) {
    const { width, height, data } = source ?? {};
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
        || data?.length !== width * height * 4) {
        throw new TypeError("Lamp source must contain a complete RGBA image");
    }
    if (![roi?.left, roi?.right, roi?.top, roi?.bottom].every(value => Number.isFinite(value) && value >= 0 && value <= 1)
        || roi.left >= roi.right || roi.top >= roi.bottom) {
        throw new RangeError("Lamp ROI must contain normalized image bounds");
    }

    const result = { width, height, data: new Uint8ClampedArray(data.length), bounds: null, pixelCount: 0 };
    const seedLeft = Math.floor(roi.left * width);
    const seedRight = Math.min(width, Math.ceil(roi.right * width));
    const seedTop = Math.floor(roi.top * height);
    const seedBottom = Math.min(height, Math.ceil(roi.bottom * height));
    // The ROI locates the light, rather than clipping it. A small search margin
    // recovers the bulb's sloping tip when it straddles the portrait ROI edge.
    const paddingX = Math.ceil((seedRight - seedLeft) * .25);
    const paddingY = Math.ceil((seedBottom - seedTop) * .2);
    const left = Math.max(0, seedLeft - paddingX);
    const right = Math.min(width, seedRight + paddingX);
    const top = Math.max(0, seedTop - paddingY);
    const bottom = Math.min(height, seedBottom + paddingY);
    const columns = right - left;
    const rows = bottom - top;
    const visited = new Uint8Array(columns * rows);
    const queue = new Int32Array(visited.length);

    const sourceOffset = local => (((Math.floor(local / columns) + top) * width) + local % columns + left) * 4;
    const isWarm = local => {
        const offset = sourceOffset(local);
        const r = data[offset], g = data[offset + 1], b = data[offset + 2];
        return data[offset + 3] > 0 && r > 190 && g > 160 && r - b > 20 && g - b > 10;
    };
    const forNeighbors = (local, visit) => {
        const x = local % columns;
        const y = Math.floor(local / columns);
        for (let dy = -1; dy <= 1; dy += 1) {
            for (let dx = -1; dx <= 1; dx += 1) {
                if ((dx === 0 && dy === 0) || x + dx < 0 || x + dx >= columns || y + dy < 0 || y + dy >= rows) continue;
                visit(local + dy * columns + dx);
            }
        }
    };

    let bulb = new Int32Array(0);
    for (let y = seedTop; y < seedBottom; y += 1) {
        for (let x = seedLeft; x < seedRight; x += 1) {
            const start = (y - top) * columns + x - left;
            if (visited[start] || !isWarm(start)) continue;
            let head = 0;
            let tail = 1;
            queue[0] = start;
            visited[start] = 1;
            while (head < tail) {
                forNeighbors(queue[head++], next => {
                    if (visited[next] || !isWarm(next)) return;
                    visited[next] = 1;
                    queue[tail++] = next;
                });
            }
            if (tail > bulb.length) bulb = queue.slice(0, tail);
        }
    }
    if (!bulb.length) return result;

    let minX = columns, maxX = 0, minY = rows, maxY = 0;
    const selected = new Uint8Array(visited.length);
    const rowLeft = new Int32Array(rows).fill(columns);
    const rowRight = new Int32Array(rows).fill(-1);
    for (const local of bulb) {
        selected[local] = 1;
        const x = local % columns, y = Math.floor(local / columns);
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        rowLeft[y] = Math.min(rowLeft[y], x);
        rowRight[y] = Math.max(rowRight[y], x);
    }

    queue.set(bulb);
    let head = 0;
    let tail = bulb.length;
    while (head < tail) {
        forNeighbors(queue[head++], next => {
            if (selected[next]) return;
            const x = next % columns, y = Math.floor(next / columns);
            if (x < minX || x > maxX || y < minY || y > maxY) return;
            const offset = sourceOffset(next);
            const r = data[offset], g = data[offset + 1], b = data[offset + 2];
            if (!data[offset + 3] || r <= 180 || g <= 175 || b > r + 8) return;
            selected[next] = 1;
            queue[tail++] = next;
        });
    }

    // Some white LED cells are separated by dark grid lines. Include every
    // bright cell enclosed by the warm outline, even without a bright path,
    // while retaining the lens's sloping contour instead of filling its bbox.
    for (let y = minY; y <= maxY; y += 1) {
        for (let x = rowLeft[y]; x <= rowRight[y]; x += 1) {
            const local = y * columns + x;
            if (selected[local]) continue;
            const offset = sourceOffset(local);
            const r = data[offset], g = data[offset + 1], b = data[offset + 2];
            if (!data[offset + 3] || r <= 180 || g <= 175 || b > r + 8) continue;
            selected[local] = 1;
            queue[tail++] = local;
        }
    }

    for (let index = 0; index < tail; index += 1) {
        const local = queue[index];
        const offset = sourceOffset(local);
        result.data[offset] = 17;
        result.data[offset + 1] = 18;
        result.data[offset + 2] = 15;
        // Every selected LED turns fully off, including white cells isolated
        // by the lens grid; preserve only the source's own transparency.
        result.data[offset + 3] = data[offset + 3];
    }
    result.bounds = { x: left + minX, y: top + minY, width: maxX - minX + 1, height: maxY - minY + 1 };
    result.pixelCount = tail;
    return result;
}

export function lampMarkup() {
    return `<div class="credits-lamp-effects" aria-hidden="true" hidden>
        <canvas class="credits-lamp-mask" hidden></canvas>
        <span class="credits-lamp-halo"></span>
        <span class="credits-lamp-sparks">${Array.from({ length: 10 }, (_, index) => `<i style="--i:${index}"></i>`).join("")}</span>
    </div>`;
}

export function clearLamp(overlay) {
    const effects = overlay.querySelector(".credits-lamp-effects");
    if (!effects) return;
    effects.hidden = true;
    const canvas = effects.querySelector(".credits-lamp-mask");
    canvas.hidden = true;
    canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
}

export function updateLamp(overlay, sourceImageData) {
    const effects = overlay.querySelector(".credits-lamp-effects");
    if (!effects) return;
    const canvas = effects.querySelector(".credits-lamp-mask");
    const halo = effects.querySelector(".credits-lamp-halo");
    const sparks = effects.querySelector(".credits-lamp-sparks");
    const context = canvas.getContext("2d");
    if (!context || !sourceImageData) return clearLamp(overlay);
    const mask = createLampMask(sourceImageData);
    if (!mask.bounds) return clearLamp(overlay);

    canvas.width = mask.width;
    canvas.height = mask.height;
    const pixels = context.createImageData(mask.width, mask.height);
    pixels.data.set(mask.data);
    context.putImageData(pixels, 0, 0);
    const { x, y, width, height } = mask.bounds;
    halo.style.left = `${(x + width / 2) / mask.width * 100}%`;
    halo.style.top = `${(y + height / 2) / mask.height * 100}%`;
    halo.style.width = `${width * 1.65 / mask.width * 100}%`;
    halo.style.height = `${height * 2.2 / mask.height * 100}%`;
    const contact = WIRE_CONTACTS[mask.width >= mask.height ? "landscape" : "portrait"];
    if (sparks) {
        sparks.style.left = `${contact.x * 100}%`;
        sparks.style.top = `${contact.y * 100}%`;
    }
    canvas.hidden = false;
    effects.hidden = false;
}
