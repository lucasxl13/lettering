export function applyHorizontalDrag(gesture, clientX, move) {
    const steps = Math.trunc((clientX - gesture.dragX) / gesture.columnStride);
    if (steps === 0) return;

    const direction = Math.sign(steps);
    const requested = Math.abs(steps);
    const moved = move(direction, requested, true);
    // Discard overshoot at a wall or stack so reversing the drag responds immediately.
    gesture.dragX = moved === requested
        ? gesture.dragX + steps * gesture.columnStride
        : clientX;
}
