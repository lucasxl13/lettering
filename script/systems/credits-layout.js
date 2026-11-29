const LAYOUTS = {
    landscape: {
        width: 1672, height: 941, top: 365, bottom: 533,
        capybaraCut: [[1188, 533], [1288, 941]],
        logo: [350, 416, 980, 110],
        oldDividers: [
            [[0, 506], [583, 574], [592, 548], [660, 554]],
            [[914, 564], [1000, 560], [1100, 554], [1200, 546], [1300, 537],
                [1400, 525], [1500, 511], [1600, 495], [1672, 485]]
        ]
    },
    portrait: {
        width: 941, height: 1672, top: 938, bottom: 1066,
        capybaraCut: [[474, 1184], [694, 1672]],
        logo: [30, 942, 892, 106],
        oldDividers: [
            [[0, 1102], [350, 1058]],
            [[515, 1107], [600, 1092], [700, 1076], [800, 1064], [941, 1050]]
        ]
    }
};

export function capybaraCutPath(orientation) {
    const [start, end] = LAYOUTS[orientation].capybaraCut;
    return `M${start.join(" ")}L${end.join(" ")}`;
}

function cropPanelOverflow(context, layout, scaleX, scaleY) {
    const pixels = context.getImageData(0, 0, context.canvas.width, context.canvas.height);
    const landscape = layout.width > layout.height;
    const [start, end] = layout.capybaraCut;
    const firstRow = Math.floor((landscape ? 690 : 1360) * scaleY);
    const lastRow = Math.min(pixels.height, Math.ceil((landscape ? 890 : 1672) * scaleY));

    for (let y = firstRow; y < lastRow; y += 1) {
        const posterY = (y + .5) / scaleY;
        const border = start[0] + (posterY - start[1]) * (end[0] - start[0]) / (end[1] - start[1]);
        // The capybara is left of this fence. Everything between it and the
        // new diagonal belongs to the neighbouring character's overflow.
        const fence = landscape
            ? 1224 - Math.max(0, Math.min(1, (posterY - 815) / 30)) * 21
            : 560;
        const firstColumn = Math.max(0, Math.floor(fence * scaleX));
        const lastColumn = Math.min(pixels.width, Math.ceil(border * scaleX));
        for (let x = firstColumn; x < lastColumn; x += 1) {
            const offset = (y * pixels.width + x) * 4;
            const r = pixels.data[offset], g = pixels.data[offset + 1], b = pixels.data[offset + 2];
            // Keep the capybara's grass inside its mobile panel; the basket
            // and boom behind it are clipped at exactly the same diagonal.
            if (!landscape && posterY > 1610 && g > b * 2 && g > r * .65 && r < 160) continue;
            const posterX = Math.floor((x + .5) / scaleX);
            const grid = posterX % 45 === 18 || Math.floor(posterY) % 45 === 27;
            pixels.data[offset] = grid ? 101 : 43;
            pixels.data[offset + 1] = grid ? 16 : 0;
            pixels.data[offset + 2] = grid ? 16 : 0;
            pixels.data[offset + 3] = 255;
        }
    }
    context.putImageData(pixels, 0, 0);
}

/** Recompose the existing artwork with straight cuts, before theme recoloring.
 * The original ImageData stays intact for the precisely positioned animations.
 */
export function composeCreditsPoster(context, original) {
    const layout = LAYOUTS[original.width >= original.height ? "landscape" : "portrait"];
    const backing = document.createElement("canvas");
    backing.width = original.width;
    backing.height = original.height;
    const backingContext = backing.getContext("2d");
    if (!backingContext) return original;
    backingContext.putImageData(original, 0, 0);

    const scaleX = original.width / layout.width;
    const scaleY = original.height / layout.height;
    context.save();
    context.scale(scaleX, scaleY);

    // Remove the old lower zigzag only along its narrow border. The grid is
    // painted in poster coordinates, so it remains aligned across the repair.
    const grid = document.createElement("canvas");
    grid.width = grid.height = 45;
    const gridContext = grid.getContext("2d");
    if (!gridContext) {
        context.restore();
        return original;
    }
    gridContext.fillStyle = "#2b0000";
    gridContext.fillRect(0, 0, 45, 45);
    gridContext.fillStyle = "#651010";
    gridContext.fillRect(18, 0, 1, 45);
    gridContext.fillRect(0, 27, 45, 1);
    context.strokeStyle = context.createPattern(grid, "repeat");
    context.lineWidth = 17;
    context.lineJoin = "miter";
    for (const divider of layout.oldDividers) {
        context.beginPath();
        divider.forEach(([x, y], index) => index ? context.lineTo(x, y) : context.moveTo(x, y));
        context.stroke();
    }

    cropPanelOverflow(context, layout, scaleX, scaleY);

    const gradient = context.createLinearGradient(0, layout.top, 0, layout.bottom);
    gradient.addColorStop(0, "#240000");
    gradient.addColorStop(.5, "#260000");
    gradient.addColorStop(1, "#180000");
    context.fillStyle = gradient;
    context.fillRect(0, layout.top, layout.width, layout.bottom - layout.top);

    if (layout.width > layout.height) {
        // Recreate the small themed light trails beside the unchanged logo.
        for (const [start, end, progress] of [[70, 320, .27], [140, 300, .57], [45, 260, .79],
            [1390, 1630, .24], [1410, 1600, .55], [1370, 1580, .78]]) {
            const light = context.createLinearGradient(start, 0, end, 0);
            light.addColorStop(0, "#260000");
            light.addColorStop(.5, "#ff2020");
            light.addColorStop(1, "#260000");
            context.fillStyle = light;
            context.fillRect(start, layout.top + (layout.bottom - layout.top) * progress, end - start, 2);
        }
    }

    // Keep the actual Lettering logo, including its original lettering/glow.
    const [x, y, width, height] = layout.logo;
    const destinationY = layout.top + (layout.bottom - layout.top - height) / 2;
    context.drawImage(backing, x * scaleX, y * scaleY, width * scaleX, height * scaleY,
        x, destinationY, width, height);
    context.restore();
    return context.getImageData(0, 0, original.width, original.height);
}
