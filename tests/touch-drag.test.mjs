import assert from "node:assert/strict";
import test from "node:test";
import { applyHorizontalDrag } from "../script/systems/touch-drag.js";

test("batches a fast drag and keeps the distance left over for the next event", () => {
    const gesture = { dragX: 100, columnStride: 30 };
    const calls = [];
    const move = (direction, steps, fromTouch) => {
        calls.push([direction, steps, fromTouch]);
        return steps;
    };

    applyHorizontalDrag(gesture, 185, move);
    applyHorizontalDrag(gesture, 189, move);
    applyHorizontalDrag(gesture, 190, move);
    applyHorizontalDrag(gesture, 160, move);

    assert.deepEqual(calls, [[1, 2, true], [1, 1, true], [-1, 1, true]]);
    assert.equal(gesture.dragX, 160);
});

test("reverses a drag after overshooting a blocked column", () => {
    const gesture = { dragX: 100, columnStride: 30 };
    let column = 7;
    const move = (direction, steps) => {
        const previous = column;
        column = Math.min(8, Math.max(0, column + direction * steps));
        return Math.abs(column - previous);
    };

    applyHorizontalDrag(gesture, 240, move);
    assert.equal(column, 8);
    applyHorizontalDrag(gesture, 210, move);
    assert.equal(column, 7);
});
