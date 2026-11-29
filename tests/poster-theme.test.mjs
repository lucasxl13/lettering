import assert from "node:assert/strict";
import test from "node:test";
import { recolorPosterPixels } from "../script/systems/poster-theme.js";

const pixels = (...colors) => new Uint8ClampedArray(colors.flat());
const rgb = (data, pixel = 0) => [...data.slice(pixel * 4, pixel * 4 + 3)];

test("maps the identity red to cyan, green and silver without changing alpha", () => {
    const source = pixels([255, 32, 32, 173]);
    for (const [target, expected] of [
        ["#20dfff", [32, 223, 255]],
        ["#0f6b29", [15, 107, 41]],
        ["#bfc0c7", [191, 192, 199]],
        ["#888", [136, 136, 136]],
    ]) {
        const result = recolorPosterPixels(source, target);
        assert.deepEqual(rgb(result), expected, target);
        assert.equal(result[3], 173);
    }
});

test("keeps wine shadows colored and darker than bright borders", () => {
    const source = pixels([255, 32, 32, 255], [64, 4, 4, 255], [12, 0, 0, 255]);
    for (const target of ["#20dfff", "#0f6b29", "#c0c0c0"]) {
        const result = recolorPosterPixels(source, target);
        const light = rgb(result);
        const shadow = rgb(result, 1);
        const deepest = rgb(result, 2);
        assert.ok(Math.max(...light) > Math.max(...shadow));
        assert.ok(Math.max(...shadow) > Math.max(...deepest));
        assert.notDeepEqual(shadow, [64, 4, 4]);
        if (target === "#20dfff") assert.ok(shadow[2] > shadow[0]);
        if (target === "#0f6b29") assert.ok(shadow[1] > shadow[0]);
        if (target === "#c0c0c0") assert.equal(shadow[0], shadow[2]);
    }
});

test("leaves white, black, neutral gray, skin, green, gold and orange artwork intact", () => {
    const source = pixels(
        [255, 255, 255, 255], [0, 0, 0, 255], [112, 109, 111, 255],
        [244, 171, 123, 255], [187, 104, 77, 255], [196, 132, 132, 255],
        [45, 88, 35, 255], [136, 128, 68, 255], [238, 183, 50, 255],
        [255, 113, 32, 255], [200, 66, 18, 255], [255, 90, 20, 255],
    );
    assert.deepEqual(recolorPosterPixels(source, "#20dfff"), source);
});

test("includes red on either side of hue zero and gently fades at the hue boundary", () => {
    const source = pixels([240, 12, 0, 255], [240, 0, 12, 255], [240, 24, 0, 255], [240, 40, 0, 255]);
    const result = recolorPosterPixels(source, "#00ffff");
    assert.deepEqual(rgb(result), [0, 240, 240]);
    assert.deepEqual(rgb(result, 1), [0, 240, 240]);
    assert.ok(result[8] > 0 && result[8] < source[8]);
    assert.ok(result[9] > source[9] && result[9] < 240);
    assert.deepEqual(rgb(result, 3), rgb(source, 3));
});

test("restores the original red theme byte for byte", () => {
    const source = pixels([255, 32, 32, 255], [49, 0, 2, 200], [255, 119, 115, 127], [255, 255, 255, 0]);
    const result = recolorPosterPixels(source, "#FF2020");
    assert.notEqual(result, source);
    assert.deepEqual(result, source);
});

test("reuses a destination while each theme is calculated from the unchanged original", () => {
    const source = pixels([255, 32, 32, 0], [48, 0, 0, 64], [220, 170, 120, 255]);
    const original = source.slice();
    const destination = new Uint8ClampedArray(source.length);
    assert.equal(recolorPosterPixels(source, "#0ff", destination), destination);
    assert.equal(destination[3], 0);
    assert.equal(destination[7], 64);
    assert.equal(recolorPosterPixels(source, "#123456", destination), destination);
    assert.deepEqual(destination, recolorPosterPixels(source, "#123456"));
    assert.deepEqual(source, original);
    recolorPosterPixels(source, "#ff2020", destination);
    assert.deepEqual(destination, original);
});

test("also supports ordinary RGBA arrays and a black target", () => {
    const source = [255, 32, 32, 255, 100, 160, 100, 127];
    const destination = new Array(source.length);
    assert.equal(recolorPosterPixels(source, "#000", destination), destination);
    assert.deepEqual(destination, [0, 0, 0, 255, 100, 160, 100, 127]);
    assert.deepEqual(source, [255, 32, 32, 255, 100, 160, 100, 127]);
});

test("rejects invalid colors, incomplete pixels, undersized or overlapping destinations", () => {
    const source = pixels([255, 32, 32, 255]);
    assert.throws(() => recolorPosterPixels(source, "red"), TypeError);
    assert.throws(() => recolorPosterPixels([255, 0, 0], "#0ff"), TypeError);
    assert.throws(() => recolorPosterPixels(source, "#0ff", new Uint8ClampedArray(3)), RangeError);
    assert.throws(() => recolorPosterPixels(source, "#0ff", source), RangeError);
    const buffer = new ArrayBuffer(12);
    const first = new Uint8ClampedArray(buffer, 0, 8);
    const overlapping = new Uint8ClampedArray(buffer, 4, 8);
    assert.throws(() => recolorPosterPixels(first, "#0ff", overlapping), RangeError);
    assert.deepEqual(source, pixels([255, 32, 32, 255]));
});
