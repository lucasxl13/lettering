const WHEEL_LAYOUTS = {
    landscape: { width: 1672, height: 941, x: 427, y: 684, radiusX: 68, radiusY: 71,
        fork: [-1, -.535], forkPath: "M-5 21L50 50",
        fender: [[52, -4], [27, 28], [17, 43], [14, 70], [0, 68], [-2, 50], [11, 20], [48, -4]] },
    portrait: { width: 941, height: 1672, x: 384, y: 1266, radiusX: 64, radiusY: 69,
        fork: [-1, -.46], forkPath: "M-5 24L50 50",
        fender: [[52, -4], [27, 28], [17, 43], [14, 70], [0, 68], [-2, 50], [11, 20], [48, -4]] },
};

const pendingWheels = new WeakMap();

export function wheelMarkup() {
    return `<div class="credits-wheel-layer" aria-hidden="true" hidden>
        <span class="credits-tire">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" focusable="false">
                <defs>
                    <mask id="credits-tire-fixed-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100">
                        <circle cx="50" cy="50" r="50" fill="#ffffff" />
                        <path class="credits-tire-fork-cutout" d="M3 17L50 50" fill="none" stroke="#000000" stroke-width="11" stroke-linecap="round" />
                        <polygon class="credits-tire-fender-cutout" fill="#000000" />
                        <circle cx="50" cy="50" r="5" fill="#000000" />
                    </mask>
                </defs>
                <g mask="url(#credits-tire-fixed-mask)">
                    <g class="credits-tire-rotor">
                        <image class="credits-tire-image" x="0" y="0" width="100" height="100" preserveAspectRatio="none" />
                    </g>
                </g>
            </svg>
        </span>
    </div>`;
}

function insidePolygon(x, y, points) {
    let inside = false;
    for (let index = 0, previous = points.length - 1; index < points.length; previous = index++) {
        const [firstX, firstY] = points[index];
        const [lastX, lastY] = points[previous];
        if ((firstY > y) !== (lastY > y)
            && x < (lastX - firstX) * (y - firstY) / (lastY - firstY) + firstX) inside = !inside;
    }
    return inside;
}

function medianChannel(histogram, count) {
    let accumulated = 0;
    for (let value = 0; value < 256; value += 1) {
        accumulated += histogram[value];
        if (accumulated >= Math.ceil(count / 2)) return value;
    }
    return 12;
}

function wheelTexture(source, layout, centerX, centerY, radiusX, radiusY) {
    const angles = 360;
    const rings = 96;
    const colors = new Uint8ClampedArray(rings * angles * 3);
    const profile = new Uint8ClampedArray(rings * 3);
    const histograms = Array.from({ length: 3 }, () => new Uint32Array(256));
    const [forkX, forkY] = layout.fork;
    const forkLengthSquared = forkX * forkX + forkY * forkY;
    for (let ring = 0; ring < rings; ring += 1) {
        const radius = (ring + .5) / rings;
        const visible = [];
        histograms.forEach(histogram => histogram.fill(0));
        for (let angle = 0; angle < angles; angle += 1) {
            const radians = angle / angles * Math.PI * 2;
            const normalX = Math.cos(radians) * radius;
            const normalY = Math.sin(radians) * radius;
            const projection = (normalX * forkX + normalY * forkY) / forkLengthSquared;
            const cross = normalX * forkY - normalY * forkX;
            const onFork = projection > 0 && projection <= 1.1
                && cross * cross / forkLengthSquared < .14 * .14;
            const onFender = insidePolygon((normalX + 1) * 50, (normalY + 1) * 50, layout.fender);
            if (onFork || onFender) continue;
            const x = Math.max(0, Math.min(source.width - 1, Math.round(centerX + normalX * radiusX)));
            const y = Math.max(0, Math.min(source.height - 1, Math.round(centerY + normalY * radiusY)));
            const input = (y * source.width + x) * 4;
            const red = source.data[input];
            const green = source.data[input + 1];
            const blue = source.data[input + 2];
            const wineGap = red > green * 1.6 && red > blue * 1.6 && green + blue < red * .7;
            const color = wineGap ? [12, 11, 15] : [red, green, blue];
            const output = (ring * angles + angle) * 3;
            for (let channel = 0; channel < 3; channel += 1) {
                colors[output + channel] = color[channel];
                histograms[channel][color[channel]] += 1;
            }
            visible.push(angle);
        }
        for (let channel = 0; channel < 3; channel += 1) {
            profile[ring * 3 + channel] = medianChannel(histograms[channel], visible.length);
        }
        if (!visible.length) continue;
        // Reconstruct the hidden fork/fender from adjacent visible angles at the
        // SAME radius. Circular interpolation joins both edges without the hard
        // wedge produced by copying a distant, opposite section of the tire.
        let next = 0;
        for (let angle = 0; angle < angles; angle += 1) {
            while (next < visible.length && visible[next] < angle) next += 1;
            if (visible[next] === angle) continue;
            const previousAngle = next ? visible[next - 1] : visible[visible.length - 1] - angles;
            const nextAngle = next < visible.length ? visible[next] : visible[0] + angles;
            const weight = (angle - previousAngle) / (nextAngle - previousAngle);
            const before = (ring * angles + (previousAngle + angles) % angles) * 3;
            const after = (ring * angles + nextAngle % angles) * 3;
            const output = (ring * angles + angle) * 3;
            for (let channel = 0; channel < 3; channel += 1) {
                colors[output + channel] = Math.round(colors[before + channel]
                    + (colors[after + channel] - colors[before + channel]) * weight);
            }
        }
    }
    return { colors, profile, angles, rings };
}

function extractWheel(source, layout) {
    // Normalize the source ellipse to a circle before rotation; the fixed outer
    // SVG restores its projected ellipse even if the full poster is stretched.
    const size = 192;
    const result = new Uint8ClampedArray(size * size * 4);
    const xScale = source.width / layout.width;
    const yScale = source.height / layout.height;
    const centerX = layout.x * xScale;
    const centerY = layout.y * yScale;
    const radiusX = layout.radiusX * xScale;
    const radiusY = layout.radiusY * yScale;
    const texture = wheelTexture(source, layout, centerX, centerY, radiusX, radiusY);
    for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
            const normalX = (x + .5) / size * 2 - 1;
            const normalY = (y + .5) / size * 2 - 1;
            const radius = Math.hypot(normalX, normalY);
            if (radius > 1) continue;
            const ring = Math.min(texture.rings - 1, Math.floor(radius * texture.rings));
            const angle = (Math.round(Math.atan2(normalY, normalX) / (Math.PI * 2) * texture.angles)
                + texture.angles) % texture.angles;
            const input = (ring * texture.angles + angle) * 3;
            const output = (y * size + x) * 4;
            const bandWeight = Math.max(0, Math.min(1, (radius - .64) / .12));
            for (let channel = 0; channel < 3; channel += 1) {
                const original = texture.colors[input + channel];
                const median = texture.profile[ring * 3 + channel];
                // The outer tire keeps its source-derived radial shading and a
                // small amount of its actual tread texture around the WHOLE
                // circumference. No unusually bright/dark repaired sector can
                // turn into a moving triangular patch on the black sidewall.
                const tread = median + Math.max(-6, Math.min(6, original - median));
                result[output + channel] = Math.round(original + (tread - original) * bandWeight);
            }
            // Opaque dark gaps cover the stationary spokes in the original art;
            // alpha is zero only outside the complete tire's circular footprint.
            result[output + 3] = 255;
        }
    }
    return { width: size, height: size, data: result,
        centerX, centerY, radiusX, radiusY };
}

export function clearWheel(overlay) {
    const state = pendingWheels.get(overlay);
    if (state) {
        state.image.removeEventListener("load", state.loaded);
        state.image.removeEventListener("error", state.errored);
        state.image.removeAttribute("href");
        pendingWheels.delete(overlay);
    }
    const layer = overlay.querySelector(".credits-wheel-layer");
    if (layer) layer.hidden = true;
}

/** Draw the complete original tire/edges/spokes; never mutate source ImageData. */
export function updateWheel(overlay, originalImageData) {
    clearWheel(overlay);
    const layer = overlay.querySelector(".credits-wheel-layer");
    const tire = overlay.querySelector(".credits-tire");
    const image = overlay.querySelector(".credits-tire-image");
    const source = originalImageData;
    if (!layer || !tire || !image || !source
        || !Number.isInteger(source.width) || !Number.isInteger(source.height)
        || source.width < 1 || source.height < 1 || source.data?.length !== source.width * source.height * 4) return null;
    const layout = WHEEL_LAYOUTS[source.width >= source.height ? "landscape" : "portrait"];
    overlay.querySelector(".credits-tire-fork-cutout")?.setAttribute("d", layout.forkPath);
    overlay.querySelector(".credits-tire-fender-cutout")?.setAttribute("points", layout.fender.map(point => point.join(",")).join(" "));
    const wheel = extractWheel(source, layout);
    const canvas = document.createElement("canvas");
    canvas.width = wheel.width;
    canvas.height = wheel.height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    const pixels = context.createImageData(wheel.width, wheel.height);
    pixels.data.set(wheel.data);
    context.putImageData(pixels, 0, 0);
    const url = canvas.toDataURL("image/png");
    tire.style.left = `${wheel.centerX / source.width * 100}%`;
    tire.style.top = `${wheel.centerY / source.height * 100}%`;
    tire.style.width = `${wheel.radiusX * 2 / source.width * 100}%`;
    tire.style.height = `${wheel.radiusY * 2 / source.height * 100}%`;

    const state = { image,
        loaded: () => { if (pendingWheels.get(overlay) === state) layer.hidden = false; },
        errored: () => { if (pendingWheels.get(overlay) === state) clearWheel(overlay); } };
    pendingWheels.set(overlay, state);
    image.addEventListener("load", state.loaded, { once: true });
    image.addEventListener("error", state.errored, { once: true });
    image.setAttribute("href", url);
    return { centerX: wheel.centerX, centerY: wheel.centerY,
        width: wheel.radiusX * 2, height: wheel.radiusY * 2 };
}
