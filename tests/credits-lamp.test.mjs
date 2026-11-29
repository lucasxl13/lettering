import assert from "node:assert/strict";
import test from "node:test";
import { createLampMask } from "../script/systems/credits-lamp.js";

const FULL_IMAGE = { left: 0, right: 1, top: 0, bottom: 1 };
function image(width, height) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let offset = 0; offset < data.length; offset += 4) data.set([38, 0, 0, 255], offset);
    return { width, height, data };
}
const paint = (source, x, y, color) => source.data.set(color, (y * source.width + x) * 4);
const alpha = (source, x, y) => source.data[(y * source.width + x) * 4 + 3];

test("follows the actual portrait bulb pixels and excludes nearby metal and distant skin", () => {
    const source = image(200, 300);
    for (let y = 201; y < 204; y += 1) for (let x = 160; x < 168; x += 1) paint(source, x, y, [255, 233, 140, 255]);
    paint(source, 163, 202, [255, 255, 255, 255]);
    paint(source, 162, 199, [235, 235, 235, 255]);
    paint(source, 100, 100, [245, 200, 135, 255]);
    const before = source.data.slice();
    const mask = createLampMask(source);
    assert.deepEqual(mask.bounds, { x: 160, y: 201, width: 8, height: 3 });
    assert.equal(mask.pixelCount, 24);
    assert.ok(alpha(mask, 163, 202) > 0, "connected white light stays part of the bulb");
    assert.equal(alpha(mask, 162, 199), 0, "metal receives no dark overlay");
    assert.equal(alpha(mask, 100, 100), 0, "other characters receive no dark overlay");
    assert.deepEqual(source.data, before);
});

test("selects one connected light without turning the enclosing rectangle into a mask", () => {
    const source = image(12, 12);
    for (let y = 4; y < 7; y += 1) for (let x = 4; x < 7; x += 1) paint(source, x, y, [255, 224, 110, 255]);
    paint(source, 5, 5, [255, 255, 255, 255]);
    paint(source, 9, 9, [255, 224, 110, 255]);
    const mask = createLampMask(source, FULL_IMAGE);
    assert.equal(mask.pixelCount, 9);
    assert.equal(alpha(mask, 9, 9), 0);
    assert.equal(alpha(mask, 3, 4), 0);
    assert.equal(alpha(mask, 7, 4), 0);
    assert.equal(alpha(mask, 5, 5), 255, "the bulb can turn completely off");
});

test("turns off white LEDs separated from the warm border by dark lens baffles", () => {
    const source = image(12, 12);
    for (let coordinate = 2; coordinate <= 9; coordinate += 1) {
        paint(source, coordinate, 2, [255, 224, 110, 255]);
        paint(source, coordinate, 9, [255, 224, 110, 255]);
        paint(source, 2, coordinate, [255, 224, 110, 255]);
        paint(source, 9, coordinate, [255, 224, 110, 255]);
    }
    paint(source, 5, 5, [255, 255, 255, 255]);
    paint(source, 1, 5, [235, 235, 235, 255]);
    const mask = createLampMask(source, FULL_IMAGE);
    assert.equal(alpha(mask, 5, 5), 255);
    assert.equal(alpha(mask, 1, 5), 0, "chrome outside the lens remains untouched");
});

test("an unlit or transparent image has no dark mask", () => {
    const source = image(8, 8);
    paint(source, 4, 4, [255, 230, 120, 0]);
    const mask = createLampMask(source, FULL_IMAGE);
    assert.equal(mask.bounds, null);
    assert.equal(mask.pixelCount, 0);
    assert.ok(mask.data.every(value => value === 0));
});

test("preserves source transparency and never modifies the original pixels", () => {
    const source = image(8, 8);
    paint(source, 4, 4, [255, 230, 120, 96]);
    const before = source.data.slice();
    const mask = createLampMask(source, FULL_IMAGE);
    assert.ok(alpha(mask, 4, 4) > 0 && alpha(mask, 4, 4) <= 96);
    assert.notEqual(mask.data, source.data);
    assert.deepEqual(source.data, before);
});

test("rejects incomplete image data and invalid search bounds", () => {
    assert.throws(() => createLampMask({ width: 2, height: 2, data: new Uint8Array(3) }), TypeError);
    assert.throws(() => createLampMask(image(8, 8), { left: .8, right: .2, top: 0, bottom: 1 }), RangeError);
});
