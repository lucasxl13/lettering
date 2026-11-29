const PRIMARY_RED = [255, 32, 32];
const PRIMARY_SATURATION = (255 - 32) / 255;
const FULL_RED_HUE = 3;
const MAX_RED_HUE = 8;
const MIN_RED_SATURATION = .5;
const FULL_RED_SATURATION = .75;

function parseHex(hex) {
    if (typeof hex !== "string" || !/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(hex)) {
        throw new TypeError("Poster theme color must be #RGB or #RRGGBB");
    }
    const expanded = hex.length === 4
        ? [...hex.slice(1)].map(digit => digit + digit).join("")
        : hex.slice(1);
    return [0, 2, 4].map(offset => parseInt(expanded.slice(offset, offset + 2), 16));
}

function buffersOverlap(source, destination) {
    return source === destination || (ArrayBuffer.isView(source) && ArrayBuffer.isView(destination)
        && source.buffer === destination.buffer
        && source.byteOffset < destination.byteOffset + destination.byteLength
        && destination.byteOffset < source.byteOffset + source.byteLength);
}

/**
 * Recolor only the poster's saturated, near-red identity pixels. HSV value and
 * saturation are scaled relative to #ff2020, keeping wine-colored shadows dark
 * even with a gray or dark-green theme. The narrow hue/saturation mask fades at
 * its edges, leaving warm skin, orange, gold and neutral artwork unchanged.
 *
 * source/destination contain RGBA bytes. An existing destination can be reused,
 * but it must not overlap source: the original pixels remain the source of truth
 * when changing themes repeatedly. No DOM or canvas state is retained here.
 */
export function recolorPosterPixels(source, targetHex, destination = new Uint8ClampedArray(source.length)) {
    if (!Number.isInteger(source?.length) || source.length % 4 !== 0) {
        throw new TypeError("Poster pixels must contain complete RGBA pixels");
    }
    if (!Number.isInteger(destination?.length) || destination.length < source.length) {
        throw new RangeError("Poster destination is smaller than the source");
    }
    if (buffersOverlap(source, destination)) {
        throw new RangeError("Poster destination must not overlap the source");
    }
    const target = parseHex(targetHex);
    if (typeof destination.set === "function") destination.set(source);
    else for (let index = 0; index < source.length; index += 1) destination[index] = source[index];

    // The original red theme must be byte-identical, including subtle highlights.
    if (target.every((channel, index) => channel === PRIMARY_RED[index])) return destination;

    const targetMax = Math.max(...target);
    const targetMin = Math.min(...target);
    const targetChroma = targetMax - targetMin;
    const valueScale = targetMax / 255;
    const saturationScale = targetMax === 0 ? 0 : targetChroma / targetMax / PRIMARY_SATURATION;
    // A constant target hue can be represented by its normalized RGB channels;
    // no per-pixel HSL conversion or trigonometry is needed.
    const hueChannels = targetChroma === 0
        ? [0, 0, 0]
        : target.map(channel => (channel - targetMin) / targetChroma);

    for (let index = 0; index < source.length; index += 4) {
        const red = source[index];
        const green = source[index + 1];
        const blue = source[index + 2];
        if (red <= green || red <= blue) continue;
        const chroma = red - Math.min(green, blue);
        if (chroma <= red * MIN_RED_SATURATION) continue;
        const hueDistance = 60 * Math.abs(green - blue) / chroma;
        if (hueDistance >= MAX_RED_HUE) continue;

        const saturation = chroma / red;
        const hueWeight = hueDistance <= FULL_RED_HUE
            ? 1 : (MAX_RED_HUE - hueDistance) / (MAX_RED_HUE - FULL_RED_HUE);
        const saturationWeight = Math.min(1,
            (saturation - MIN_RED_SATURATION) / (FULL_RED_SATURATION - MIN_RED_SATURATION));
        const weight = hueWeight * saturationWeight;
        const value = red * valueScale;
        const nextChroma = value * Math.min(1, saturation * saturationScale);
        const minimum = value - nextChroma;
        for (let channel = 0; channel < 3; channel += 1) {
            const recolored = minimum + nextChroma * hueChannels[channel];
            destination[index + channel] = Math.round(source[index + channel]
                + (recolored - source[index + channel]) * weight);
        }
        // Alpha was copied unchanged above, including partially transparent edges.
    }
    return destination;
}
