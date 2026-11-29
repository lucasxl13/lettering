import { setRoute } from "../systems/router.js";
import { getLanguage, t } from "../systems/language.js";
import { startGridEffects } from "../systems/grid-effects.js";
import { applyProgressionAward, getSession } from "../systems/auth.js";
import { ApiRequestError } from "../api/apiClient.js";
import { playEffect } from "../systems/audio-player.js";
import { maybeStartTour, startTour } from "../systems/tour-guide.js";
import { applyHorizontalDrag } from "../systems/touch-drag.js";
import { createCycleLetterBatch, createWordCycle, registerWordSuccess } from "../systems/word-cycle.js";
import {
    applyPowerToBoard,
    COMBO_WINDOW_MS,
    createGameplayState,
    POWER_TYPES,
    registerCombo,
    registerTargetWord,
    releasePendingPower
} from "../systems/power-ups.js";
import {
    getMatches,
    getMatchState,
    postLeaveMatch,
    postMatch,
    postMatchPiece,
    postConfirmMatchWord,
    postUseMatchPower,
    postPauseMatch,
    postResumeMatch
} from "../api/matchesApi.js";

const BOARD_ROWS = 10;
const BOARD_COLUMNS = 9;
const PIECE_SIZE = 4;
const VOWELS = new Set(["A", "E", "I", "O", "U"]);
const COMBO_WARNING_MS = 5_000;

export async function loadClassic(onBack, options = {}) {
    const app = document.getElementById("app");
    const authenticated = Boolean(getSession()?.token);
    const mode = options.mode ?? "classic";
    const theme = options.theme ?? null;
    let wordTarget = mode === "learning" ? Number(options.wordTarget ?? 5) : null;
    let initialSnapshot = null;
    setRoute("classic", { mode, theme, wordTarget });

    if (authenticated) {
        try {
            initialSnapshot = await loadOrCreateAuthenticatedMatch({
                mode,
                theme,
                wordTarget,
                language: "en-US"
            });
            if (mode === "learning") {
                wordTarget = Number(initialSnapshot.match.wordTarget ?? wordTarget);
            }
        } catch (error) {
            window.alert(getGameRequestError(error));
            onBack?.();
            return;
        }
    }

    const [dictionary, letterWeights, thematicDictionary] = await Promise.all([
        authenticated ? Promise.resolve([]) : loadDictionary(),
        authenticated ? Promise.resolve(new Map()) : loadLetterWeights(),
        mode === "learning" ? loadDictionary(theme) : Promise.resolve([])
    ]);
    const thematicWords = new Set(thematicDictionary.map(entry => entry.word));
    const board = Array.from(
        { length: BOARD_ROWS },
        () => Array(BOARD_COLUMNS).fill(null)
    );
    if (authenticated) fillBoardFromCells(board, initialSnapshot.match.board.cells);
    // Partida de convidado não existe no servidor: restaura o que foi salvo antes do F5.
    const guestSave = authenticated ? null : readGuestMatch({ mode, theme, wordTarget });
    if (guestSave) fillBoardFromSaved(board, guestSave.board);
    const cycleDictionary = mode === "learning" ? thematicDictionary : dictionary;
    let wordCycle = authenticated
        ? initialSnapshot.match.wordCycle
        : guestSave ? guestSave.wordCycle
        : mode === "hardcore" ? null
        : createWordCycle(cycleDictionary, theme ?? "general");
    let letterRotationIndex = guestSave?.letterRotationIndex ?? 0;
    let currentBatch = authenticated
        ? initialSnapshot.match.letterOptions
        : guestSave ? guestSave.currentBatch
        : createModeLetterBatch(mode, letterWeights, thematicDictionary, letterRotationIndex++, wordCycle, board);
    const activeBlock = guestSave?.activeBlock ?? { row: 0, column: Math.floor(BOARD_COLUMNS / 2) };
    let horizontalMovement = 0;
    let selectedLetterIndex = guestSave?.selectedLetterIndex ?? 0;
    let elapsedSeconds = authenticated
        ? Math.floor(initialSnapshot.match.player.gameTimeMs / 1000)
        : guestSave?.elapsedSeconds ?? 0;
    const initialGuestLives = mode === "hardcore" ? 1 : 3;
    let lives = authenticated ? initialSnapshot.match.player.livesRemaining : guestSave?.lives ?? initialGuestLives;
    let score = authenticated ? initialSnapshot.match.player.score : guestSave?.score ?? 0;
    let gameplayState = createGameplayState(
        authenticated ? initialSnapshot.match.gameplayState : guestSave?.gameplayState
    );
    let comboExpiresAt = gameplayState.comboMultiplier > 0 ? Date.now() + COMBO_WINDOW_MS : 0;
    let pendingWord = authenticated && initialSnapshot.match.pendingWord
        ? normalizeServerWord(initialSnapshot.match.pendingWord)
        : guestSave?.pendingWord ?? null;
    const foundWords = authenticated
        ? initialSnapshot.match.foundWords.map(normalizeServerWord)
        : guestSave?.foundWords ?? [];
    const thematicFoundWords = new Set(
        foundWords
            .map(item => item.word)
            .filter(word => thematicWords.has(word))
    );
    let paused = authenticated && initialSnapshot.match.player.status === "paused";
    let requestPending = false;
    let gameEnded = false;
    const matchId = authenticated ? initialSnapshot.match.id : null;
    let boardVersion = authenticated ? initialSnapshot.match.board.version : 0;

    app.innerHTML = `
        <main class="classic-screen">
            <div class="classic-layout">
                <section class="board-area">
                    <header class="board-header">
                        <div class="board-stats">
                            <div class="board-stat">
                                <span>${t("score")}</span>
                                <strong id="score">${score}</strong>
                            </div>

                            <div class="board-stat combo-stat" aria-label="${t("combo")}">
                                <span>${t("combo")}</span>
                                <strong id="combo-multiplier">${formatCombo(gameplayState.comboMultiplier)}</strong>
                                <span class="combo-time-bar" aria-hidden="true">
                                    <i id="combo-time-fill"></i>
                                </span>
                            </div>

                            <div class="board-lives" aria-label="${t("lives")}">
                                <span>${t("lives")}:</span>
                                <strong id="lives-count">${lives}</strong>
                            </div>

                            <div class="board-stat board-time">
                                <span>${t("elapsed_time")}</span>
                                <strong id="elapsed-time">${formatTime(elapsedSeconds)}</strong>
                            </div>
                        </div>

                        <div class="board-actions">
                            <button class="board-action" id="game-tour-button" type="button" aria-label="${t("help")}" title="${t("help")}">?</button>
                            <button class="board-action" id="pause-game" type="button" aria-label="${t("pause_game")}">II</button>
                        </div>
                    </header>

                    <div class="power-toolbar" id="power-toolbar" aria-label="${t("power_ups")}">
                        ${createPowerToolbar(gameplayState)}
                    </div>

                    <div class="current-batch" aria-label="${t("piece_letters")}">
                        ${createCurrentBatch(currentBatch, selectedLetterIndex)}
                    </div>

                    <div class="active-word-cycle ${wordCycle ? "" : "hidden"}" id="active-word-cycle">
                        ${createWordCycleMarkup(wordCycle)}
                    </div>

                    <div
                        class="classic-board"
                        role="grid"
                        aria-label="${t("game_board")}"
                        aria-rowcount="${BOARD_ROWS}"
                        aria-colcount="${BOARD_COLUMNS}"
                    >
                        ${createBoardCells()}
                    </div>
                    <div class="combo-burst-layer" id="combo-burst-layer" aria-live="polite"></div>
                    <div class="mobile-gesture-hint" id="mobile-gesture-hint" role="status">
                        ${t("mobile_gesture_hint")}
                    </div>
                </section>

                <aside class="found-words-panel">
                    <div class="found-words-title">
                        <div>
                            <h2>${t("found_words")}</h2>
                            <small>${t("match_history")}</small>
                        </div>
                        <strong id="found-words-count">${wordTarget ? `0/${wordTarget}` : "0"}</strong>
                    </div>

                    <div class="found-words-list" id="found-words-list">
                        <p>${t("no_words_found")}</p>
                    </div>
                </aside>
            </div>
        </main>
    `;

    const screen = document.querySelector(".classic-screen");
    const pauseButton = document.getElementById("pause-game");
    const timeDisplay = document.getElementById("elapsed-time");
    const livesDisplay = document.getElementById("lives-count");
    const scoreDisplay = document.getElementById("score");
    const comboDisplay = document.getElementById("combo-multiplier");
    const comboStat = document.querySelector(".combo-stat");
    const comboTimeFill = document.getElementById("combo-time-fill");
    const comboBurstLayer = document.getElementById("combo-burst-layer");
    const powerToolbar = document.getElementById("power-toolbar");
    const foundWordsCount = document.getElementById("found-words-count");
    const foundWordsList = document.getElementById("found-words-list");
    const boardCells = [...document.querySelectorAll(".board-cell")];
    const boardElement = document.querySelector(".classic-board");
    const currentBatchElement = document.querySelector(".current-batch");
    const wordCycleElement = document.getElementById("active-word-cycle");
    const mobileGestureHint = document.getElementById("mobile-gesture-hint");
    let foundWordsFitFrame = null;
    const foundWordsResizeObserver = new ResizeObserver(scheduleFoundWordsFit);
    foundWordsResizeObserver.observe(foundWordsList);
    let boardFitFrame = null;
    const boardFitResizeObserver = new ResizeObserver(scheduleBoardFit);
    [screen, ...boardElement.parentElement.children]
        .filter(element => element !== boardElement)
        .forEach(element => boardFitResizeObserver.observe(element));
    fitBoardToScreen();
    let touchStart = null;
    let touchHoldTimeout = null;
    let touchDropInterval = null;
    let touchAccelerationQueued = false;
    let ignoreNextBoardClick = false;
    let lastTouchInteraction = 0;

    powerToolbar.addEventListener("click", event => {
        const button = event.target.closest("[data-power]");
        if (!button || button.disabled || gameEnded || paused || requestPending) return;
        const type = button.dataset.power;
        void usePower(type);
    });

    currentBatchElement.addEventListener("click", event => {
        if (gameEnded) return;
        const button = event.target.closest(".current-letter");
        if (!button) return;

        selectedLetterIndex = Number(button.dataset.letterIndex);
        vibrate(6);
        renderCurrentBatch();
        renderBoard();
    });

    boardElement.addEventListener("click", event => {
        if (Date.now() - lastTouchInteraction < 700) return;

        if (ignoreNextBoardClick) {
            ignoreNextBoardClick = false;
            return;
        }

        if (event.target.closest(".word-match")) {
            confirmPendingWord();
            return;
        }

        selectNextLetter();
    });

    boardElement.addEventListener("pointerdown", event => {
        if (event.pointerType !== "touch" || gameEnded || paused) return;
        if (touchStart) return;
        clearTouchDrop();
        lastTouchInteraction = Date.now();
        touchStart = {
            x: event.clientX,
            y: event.clientY,
            pointerId: event.pointerId,
            wordCell: event.target.closest(".word-match"),
            axis: null,
            dragX: event.clientX,
            columnStride: Math.max(22, boardElement.getBoundingClientRect().width / BOARD_COLUMNS * .9),
            moved: false,
            accelerated: false
        };
        boardElement.setPointerCapture?.(event.pointerId);

        touchHoldTimeout = window.setTimeout(() => {
            if (!touchStart || touchStart.moved) return;
            touchStart.accelerated = true;
            touchAccelerationQueued = true;
            void dropBlock();
            touchDropInterval = window.setInterval(() => void dropBlock(), 180);
        }, 280);
    });

    boardElement.addEventListener("pointermove", event => {
        if (event.pointerType !== "touch" || touchStart?.pointerId !== event.pointerId) return;
        const deltaX = event.clientX - touchStart.x;
        const deltaY = event.clientY - touchStart.y;
        if (!touchStart.moved) {
            if (Math.hypot(deltaX, deltaY) <= 12) return;
            touchStart.moved = true;
            touchStart.axis = Math.abs(deltaX) >= Math.abs(deltaY) ? "horizontal" : "vertical";
            stopTouchAcceleration();
        }

        if (touchStart.axis !== "horizontal") return;
        applyHorizontalDrag(touchStart, event.clientX, moveHorizontally);
    });

    boardElement.addEventListener("pointerup", event => {
        if (event.pointerType !== "touch" || touchStart?.pointerId !== event.pointerId) return;

        if (gameEnded) {
            clearTouchDrop();
            touchStart = null;
            return;
        }

        const tappedWord = touchStart.wordCell;
        const moved = touchStart.moved;
        const accelerated = touchStart.accelerated;
        clearTouchDrop();
        touchAccelerationQueued = false;
        touchStart = null;
        ignoreNextBoardClick = true;
        window.setTimeout(() => { ignoreNextBoardClick = false; }, 400);

        if (accelerated) return;

        if (moved) return;

        if (tappedWord) {
            confirmPendingWord();
            return;
        }

        selectNextLetter();
    });

    function cancelTouch(event) {
        if (touchStart?.pointerId !== event.pointerId) return;
        stopTouchAcceleration();
        touchStart = null;
    }
    boardElement.addEventListener("pointercancel", cancelTouch);
    boardElement.addEventListener("lostpointercapture", cancelTouch);

    const stopTouchAcceleration = () => {
        clearTouchDrop();
        touchAccelerationQueued = false;
    };
    window.addEventListener("pointerup", stopTouchAcceleration, true);
    window.addEventListener("pointercancel", stopTouchAcceleration, true);
    window.addEventListener("touchend", stopTouchAcceleration, true);
    window.addEventListener("touchcancel", stopTouchAcceleration, true);
    window.addEventListener("blur", stopTouchAcceleration);

    boardElement.addEventListener("contextmenu", event => {
        event.preventDefault();
    });

    function clearTouchDrop() {
        window.clearTimeout(touchHoldTimeout);
        window.clearInterval(touchDropInterval);
        touchHoldTimeout = null;
        touchDropInterval = null;
    }

    function vibrate(pattern) {
        if (typeof navigator.vibrate !== "function") return;
        navigator.vibrate(pattern);
    }

    function renderCurrentBatch() {
        currentBatchElement.innerHTML = createCurrentBatch(currentBatch, selectedLetterIndex);
    }

    function renderWordCycle() {
        wordCycleElement.classList.toggle("hidden", !wordCycle);
        wordCycleElement.innerHTML = createWordCycleMarkup(wordCycle);
    }

    function renderPowerToolbar() {
        powerToolbar.innerHTML = createPowerToolbar(gameplayState);
    }

    function renderCombo(showBurst = false, points = 0) {
        const multiplier = gameplayState.comboMultiplier;
        const remaining = Math.max(0, comboExpiresAt - Date.now());
        const progress = Math.min(100, remaining / COMBO_WINDOW_MS * 100);
        comboDisplay.textContent = formatCombo(gameplayState.comboMultiplier);
        comboDisplay.classList.toggle("active", multiplier > 1);
        comboStat.classList.toggle("chaining", multiplier > 0 && remaining > 0);
        comboStat.classList.toggle(
            "combo-warning",
            multiplier > 0 && remaining > 0 && remaining <= COMBO_WARNING_MS
        );
        comboTimeFill.style.width = `${progress}%`;

        if (showBurst && multiplier > 1) showComboBurst(multiplier, points);
    }

    function showComboBurst(multiplier, points) {
        const labelKey = multiplier >= 8
            ? "ultra_combo"
            : multiplier >= 6
                ? "mega_combo"
                : multiplier >= 4
                    ? "super_combo"
                    : "combo";
        const accent = multiplier >= 8
            ? "#ff4fb3"
            : multiplier >= 6
                ? "#ff7a30"
                : multiplier >= 4
                    ? "#ffe047"
                    : "var(--primary-color)";
        const burst = document.createElement("div");
        burst.className = "combo-burst";
        burst.style.setProperty("--combo-accent", accent);
        burst.style.setProperty("--combo-tilt", `${(Math.random() * 10 - 5).toFixed(1)}deg`);
        burst.innerHTML = `
            <span>${t(labelKey)}</span>
            <strong>${multiplier}x</strong>
            <small>+${Math.max(0, Math.floor(Number(points) || 0))}</small>
        `;
        comboBurstLayer.replaceChildren(burst);

        screen.style.setProperty("--combo-accent", accent);
        screen.classList.remove("combo-hit");
        void screen.offsetWidth;
        screen.classList.add("combo-hit");
        scoreDisplay.classList.remove("combo-score-hit");
        void scoreDisplay.offsetWidth;
        scoreDisplay.classList.add("combo-score-hit");
        window.setTimeout(() => {
            burst.remove();
            screen.classList.remove("combo-hit");
            scoreDisplay.classList.remove("combo-score-hit");
        }, 1_150);
    }

    async function usePower(type) {
        if (!POWER_TYPES.includes(type) || gameplayState.powers[type] < 1) return;
        if (authenticated) {
            requestPending = true;
            try {
                const result = await postUseMatchPower(matchId, {
                    type,
                    boardVersion
                });
                boardVersion = result.boardVersion;
                fillBoardFromCells(board, result.board.cells);
                gameplayState = createGameplayState(result.gameplayState);
                pendingWord = null;
            } catch (error) {
                if (error instanceof ApiRequestError && error.code === "STALE_BOARD_VERSION") {
                    try {
                        applyAuthenticatedSnapshot(await getMatchState(matchId));
                    } catch (syncError) {
                        showMatchConnectionError(syncError);
                    }
                } else {
                    showMatchConnectionError(error);
                }
                return;
            } finally {
                requestPending = false;
            }
        } else {
            const result = applyPowerToBoard(board, type);
            if (!result.used) return;
            gameplayState.powers[type] -= 1;
            releasePendingPower(gameplayState);
            pendingWord = null;
        }
        playEffect("word", .6);
        renderPowerToolbar();
        renderBoard();
    }

    function selectNextLetter() {
        if (gameEnded || requestPending || currentBatch.length === 0) return;
        selectedLetterIndex = (selectedLetterIndex + 1) % PIECE_SIZE;
        vibrate(6);
        renderCurrentBatch();
        renderBoard();
    }

    function renderBoard() {
        boardCells.forEach((_, index) => renderBoardCell(index));
    }

    function renderBoardCell(index) {
        const cell = boardCells[index];
        const row = Math.floor(index / BOARD_COLUMNS);
        const column = index % BOARD_COLUMNS;
        const lockedLetter = board[row][column];
        const isFalling = currentBatch.length > 0
            && row === activeBlock.row
            && column === activeBlock.column;

        cell.classList.toggle("locked", Boolean(lockedLetter));
        cell.classList.toggle("falling", isFalling);
        cell.classList.toggle("falling-left", isFalling && horizontalMovement < 0);
        cell.classList.toggle("falling-right", isFalling && horizontalMovement > 0);
        cell.classList.toggle("word-match", pendingWord?.cells.includes(index) ?? false);
        cell.textContent = isFalling
            ? getOptionLetter(currentBatch[selectedLetterIndex])
            : lockedLetter ?? "";
    }

    function renderPieceMove(previousRow, previousColumn) {
        renderBoardCell(previousRow * BOARD_COLUMNS + previousColumn);
        renderBoardCell(activeBlock.row * BOARD_COLUMNS + activeBlock.column);
    }

    function canMove(row, column) {
        return row >= 0
            && row < BOARD_ROWS
            && column >= 0
            && column < BOARD_COLUMNS
            && !board[row][column];
    }

    function moveHorizontally(direction, steps = 1, fromTouch = false) {
        if (gameEnded || paused || requestPending) return 0;
        const previousColumn = activeBlock.column;
        for (let step = 0; step < steps && canMove(activeBlock.row, activeBlock.column + direction); step++) {
            activeBlock.column += direction;
        }
        if (activeBlock.column === previousColumn) return 0;

        horizontalMovement = fromTouch ? 0 : direction;
        playEffect("select", .38);
        vibrate(5);
        renderPieceMove(activeBlock.row, previousColumn);
        horizontalMovement = 0;
        return Math.abs(activeBlock.column - previousColumn);
    }

    async function dropBlock() {
        if (gameEnded || paused || requestPending || currentBatch.length === 0) return;

        const nextRow = activeBlock.row + 1;

        if (canMove(nextRow, activeBlock.column)) {
            const previousRow = activeBlock.row;
            activeBlock.row = nextRow;
            renderPieceMove(previousRow, activeBlock.column);
            return;
        }

        if (authenticated) {
            await submitAuthenticatedPiece();
            return;
        }

        const reachedTop = activeBlock.row === 0;
        const placedCell = { row: activeBlock.row, column: activeBlock.column };
        board[activeBlock.row][activeBlock.column] = getOptionLetter(
            currentBatch[selectedLetterIndex]
        );
        playEffect("drop", .55);
        vibrate(16);

        if (reachedTop) {
            loseLife();
            if (!gameEnded) {
                currentBatch = createModeLetterBatch(
                    mode, letterWeights, thematicDictionary, letterRotationIndex++, wordCycle, board
                );
                selectedLetterIndex = 0;
                activeBlock.row = 0;
                renderCurrentBatch();
                renderBoard();
            }
            return;
        }

        currentBatch = createModeLetterBatch(
            mode, letterWeights, thematicDictionary, letterRotationIndex++, wordCycle, board
        );
        selectedLetterIndex = 0;
        activeBlock.row = 0;
        renderCurrentBatch();

        pendingWord = findBestWord(board, dictionary, placedCell);
        renderBoard();
    }

    async function submitAuthenticatedPiece() {
        const selectedOption = currentBatch[selectedLetterIndex];
        if (!selectedOption?.pieceId) return;

        requestPending = true;
        try {
            const result = await postMatchPiece(matchId, {
                pieceId: selectedOption.pieceId,
                column: activeBlock.column,
                boardVersion
            });

            boardVersion = result.boardVersion;
            fillBoardFromCells(board, result.board.cells);
            currentBatch = result.letterOptions;
            wordCycle = result.wordCycle ?? wordCycle;
            selectedLetterIndex = 0;
            activeBlock.row = 0;
            score = result.currentScore;
            const lostLife = result.livesRemaining < lives;
            lives = result.livesRemaining;
            playEffect(lostLife ? "life" : "drop", lostLife ? .8 : .55);
            vibrate(lostLife ? [24, 30, 24] : 16);

            pendingWord = result.foundWord
                ? normalizeServerWord(result.foundWord)
                : null;

            scoreDisplay.textContent = String(score);
            updateLivesDisplay(livesDisplay, lives);
            updateFoundWordsCount();
            renderCurrentBatch();
            renderWordCycle();
            renderFoundWords();
            renderBoard();

            if (result.gameOver) {
                applyProgressionAward(result.progressionAward);
                showGameOver(result.progressionAward);
            }
        } catch (error) {
            if (error instanceof ApiRequestError && error.code === "STALE_BOARD_VERSION") {
                try {
                    const snapshot = await getMatchState(matchId);
                    applyAuthenticatedSnapshot(snapshot);
                } catch (syncError) {
                    showMatchConnectionError(syncError);
                }
            } else if (error instanceof ApiRequestError && error.code === "MATCH_PAUSED") {
                paused = true;
            } else {
                showMatchConnectionError(error);
            }
        } finally {
            requestPending = false;
            if (touchAccelerationQueued && touchStart && !gameEnded) {
                void dropBlock();
            }
        }
    }

    function applyAuthenticatedSnapshot(snapshot) {
        boardVersion = snapshot.match.board.version;
        fillBoardFromCells(board, snapshot.match.board.cells);
        currentBatch = snapshot.match.letterOptions;
        wordCycle = snapshot.match.wordCycle ?? wordCycle;
        gameplayState = createGameplayState(snapshot.match.gameplayState);
        comboExpiresAt = gameplayState.comboMultiplier > 0 ? Date.now() + COMBO_WINDOW_MS : 0;
        selectedLetterIndex = 0;
        activeBlock.row = 0;
        score = snapshot.match.player.score;
        lives = snapshot.match.player.livesRemaining;
        elapsedSeconds = Math.floor(snapshot.match.player.gameTimeMs / 1000);
        paused = snapshot.match.player.status === "paused";
        pendingWord = snapshot.match.pendingWord
            ? normalizeServerWord(snapshot.match.pendingWord)
            : null;
        foundWords.splice(
            0,
            foundWords.length,
            ...snapshot.match.foundWords.map(normalizeServerWord)
        );
        thematicFoundWords.clear();
        foundWords.forEach(item => {
            if (thematicWords.has(item.word)) thematicFoundWords.add(item.word);
        });

        scoreDisplay.textContent = String(score);
        timeDisplay.textContent = formatTime(elapsedSeconds);
        updateLivesDisplay(livesDisplay, lives);
        updateFoundWordsCount();
        renderCurrentBatch();
        renderWordCycle();
        renderPowerToolbar();
        renderCombo();
        renderFoundWords();
        renderBoard();
    }

    function loseLife() {
        lives -= 1;
        playEffect("life", .8);
        vibrate([24, 30, 24]);
        updateLivesDisplay(livesDisplay, lives);

        board.forEach(row => row.fill(null));
        pendingWord = null;
        if (wordCycle && lives > 0) {
            const previousWords = wordCycle.activeWords.map(item => item.word);
            wordCycle = createWordCycle(cycleDictionary, theme ?? "general", previousWords);
            renderWordCycle();
        }
        renderBoard();

        if (lives === 0) {
            showGameOver();
        }
    }

    function handleKeyboard(event) {
        const key = event.key.toLowerCase();

        if (event.key === "Escape") {
            if (document.querySelector(".pause-overlay, .game-over-overlay, .tour-guide")) return;
            event.preventDefault();
            void openPauseMenu();
            return;
        }

        if (key === "q" && !paused) {
            selectNextLetter();
            event.preventDefault();
            return;
        }

        if (paused) return;

        if (event.code === "Space" && pendingWord) {
            confirmPendingWord();
            event.preventDefault();
            return;
        }

        if (key === "e") {
            const availablePower = POWER_TYPES.find(type => gameplayState.powers[type] > 0);
            if (availablePower && !requestPending) void usePower(availablePower);
            event.preventDefault();
            return;
        }

        if (event.key === "ArrowLeft" || key === "a") moveHorizontally(-1);
        if (event.key === "ArrowRight" || key === "d") moveHorizontally(1);
        if (event.key === "ArrowDown" || key === "s") dropBlock();

        if (["ArrowLeft", "ArrowRight", "ArrowDown"].includes(event.key)
            || ["a", "d", "s"].includes(key)) {
            event.preventDefault();
        }
    }

    async function confirmPendingWord() {
        if (gameEnded || !pendingWord || paused) return;

        if (authenticated) {
            await confirmAuthenticatedWord();
            return;
        }

        const isChosenWord = wordCycle?.activeWords.some(
            item => item.word === pendingWord.word
        ) ?? false;
        const basePoints = pendingWord.entry.score
            ?? pendingWord.word.length * 10;
        const comboMultiplier = registerCombo(gameplayState);
        comboExpiresAt = Date.now() + COMBO_WINDOW_MS;
        const points = basePoints * comboMultiplier;

        if (pendingWord.direction === "horizontal") {
            board.splice(pendingWord.line, 1);
            board.unshift(Array(BOARD_COLUMNS).fill(null));
        } else {
            board.forEach(row => {
                row[pendingWord.line] = null;
            });
        }

        score += points;
        playEffect("word", .75);
        vibrate([12, 22, 18]);
        if (!foundWords.some(item => item.word === pendingWord.word)) {
            foundWords.unshift({ ...pendingWord, points });
        }
        if (thematicWords.has(pendingWord.word)) thematicFoundWords.add(pendingWord.word);
        if (wordCycle) {
            registerWordSuccess(wordCycle, pendingWord.word, cycleDictionary);
            if (isChosenWord) registerTargetWord(gameplayState);
            renderWordCycle();
        }
        scoreDisplay.textContent = String(score);
        renderCombo(true, points);
        renderPowerToolbar();
        updateFoundWordsCount();
        pendingWord = null;

        renderFoundWords();
        renderBoard();
        checkThematicVictory();
    }

    async function confirmAuthenticatedWord() {
        if (requestPending) return;
        requestPending = true;

        try {
            const result = await postConfirmMatchWord(matchId, boardVersion);
            boardVersion = result.boardVersion;
            fillBoardFromCells(board, result.board.cells);
            score = result.currentScore;
            playEffect("word", .75);
            vibrate([12, 22, 18]);
            const confirmedWord = normalizeServerWord(result.confirmedWord);
            wordCycle = result.wordCycle ?? wordCycle;
            gameplayState = result.gameplayState
                ? createGameplayState(result.gameplayState)
                : gameplayState;
            comboExpiresAt = Date.now() + COMBO_WINDOW_MS;
            if (!foundWords.some(item => item.word === confirmedWord.word)) {
                foundWords.unshift(confirmedWord);
            }
            if (thematicWords.has(confirmedWord.word)) thematicFoundWords.add(confirmedWord.word);
            pendingWord = null;

            scoreDisplay.textContent = String(score);
            renderCombo(true, result.confirmedWord.pointsEarned);
            renderPowerToolbar();
            updateFoundWordsCount();
            renderFoundWords();
            renderWordCycle();
            renderBoard();
            // Em partidas autenticadas, somente o servidor encerra o objetivo.
            if (result.completed) {
                applyProgressionAward(result.progressionAward);
                showVictory(result.progressionAward);
            }
        } catch (error) {
            if (error instanceof ApiRequestError && error.code === "STALE_BOARD_VERSION") {
                try {
                    const snapshot = await getMatchState(matchId);
                    applyAuthenticatedSnapshot(snapshot);
                } catch (syncError) {
                    showMatchConnectionError(syncError);
                }
            } else {
                showMatchConnectionError(error);
            }
        } finally {
            requestPending = false;
        }
    }

    function renderFoundWords() {
        if (foundWords.length === 0) {
            foundWordsList.innerHTML = `<p>${t("no_words_found")}</p>`;
            return;
        }

        foundWordsList.innerHTML = foundWords.slice(0, 10).map(item => `
            <article class="found-word-item">
                <div>
                    <strong>${item.word}</strong>
                    <small>${getWordTranslation(item.entry)}</small>
                </div>
                <span>+${item.points}</span>
            </article>
        `).join("");
        scheduleFoundWordsFit();
    }

    function scheduleBoardFit() {
        if (boardFitFrame !== null) window.cancelAnimationFrame(boardFitFrame);
        boardFitFrame = window.requestAnimationFrame(() => {
            boardFitFrame = null;
            fitBoardToScreen();
        });
    }

    // The board is sized from the height left after the header, powers, current piece and
    // round words, measured from the real elements (they change with the mode, the language
    // and the window size), so the whole game always fits on screen.
    function fitBoardToScreen() {
        if (!screen.isConnected) return;
        const screenStyle = window.getComputedStyle(screen);
        let used = parseFloat(screenStyle.paddingTop) + parseFloat(screenStyle.paddingBottom);
        for (const element of boardElement.parentElement.children) {
            if (element === boardElement) continue;
            const style = window.getComputedStyle(element);
            if (style.display === "none" || style.position === "absolute" || style.position === "fixed") continue;
            used += element.getBoundingClientRect().height + parseFloat(style.marginTop) + parseFloat(style.marginBottom);
        }
        const available = Math.max(0, Math.floor(screen.clientHeight - used - 2));
        const value = `${available}px`;
        if (screen.style.getPropertyValue("--max-board-height") !== value) {
            screen.style.setProperty("--max-board-height", value);
        }
    }

    function scheduleFoundWordsFit() {
        if (foundWordsFitFrame !== null) window.cancelAnimationFrame(foundWordsFitFrame);
        foundWordsFitFrame = window.requestAnimationFrame(() => {
            foundWordsFitFrame = null;
            fitFoundWordsToAvailableHeight();
        });
    }

    function fitFoundWordsToAvailableHeight() {
        const items = [...foundWordsList.querySelectorAll(".found-word-item")];
        if (items.length === 0 || !foundWordsList.isConnected) return;

        items.forEach(item => { item.hidden = false; });
        const availableBottom = foundWordsList.getBoundingClientRect().bottom + .5;
        let available = true;

        items.forEach((item, index) => {
            if (index > 0 && (!available || item.getBoundingClientRect().bottom > availableBottom)) {
                item.hidden = true;
                available = false;
            }
        });
    }

    function updateFoundWordsCount() {
        foundWordsCount.textContent = wordTarget
            ? `${Math.min(thematicFoundWords.size, wordTarget)}/${wordTarget}`
            : String(foundWords.length);
    }

    function checkThematicVictory() {
        if (!wordTarget || thematicFoundWords.size < wordTarget || gameEnded) return;
        showVictory();
    }

    function showVictory(progressionAward = null) {
        gameEnded = true;
        paused = true;
        stopGame();
        playEffect("victory", .8);

        const overlay = document.createElement("div");
        overlay.className = "game-over-overlay victory-overlay";
        overlay.innerHTML = `
            <section class="game-over-menu victory-menu" role="dialog" aria-modal="true" aria-labelledby="victory-title">
                <h2 id="victory-title">${t("thematic_victory")}</h2>
                <p>${t("thematic_victory_message").replace("{count}", String(wordTarget))}</p>
                <strong class="victory-time">${formatTime(elapsedSeconds)}</strong>
                ${createProgressionAwardMarkup(progressionAward)}
                <button class="pause-button" id="restart-after-victory">${t("restart")}</button>
                <button class="pause-button" id="leave-after-victory">${t("leave_game")}</button>
            </section>
        `;

        document.body.appendChild(overlay);
        const finishRequest = Promise.resolve();

        overlay.querySelector("#restart-after-victory").addEventListener("click", async () => {
            await finishRequest;
            overlay.remove();
            loadClassic(onBack, options);
        });

        overlay.querySelector("#leave-after-victory").addEventListener("click", async () => {
            await finishRequest;
            overlay.remove();
            onBack?.();
        });
    }

    function showMatchConnectionError(error) {
        if (document.querySelector(".match-error-overlay")) return;
        paused = true;

        const overlay = document.createElement("div");
        overlay.className = "pause-overlay match-error-overlay";
        overlay.innerHTML = `
            <section class="pause-menu" role="alertdialog" aria-modal="true" aria-labelledby="match-error-title">
                <h2 id="match-error-title">${t("connection_problem")}</h2>
                <p class="match-error-message"></p>
                <button class="pause-button" id="retry-match">${t("retry_connection")}</button>
                <button class="pause-button" id="leave-failed-match">${t("leave_game")}</button>
            </section>
        `;
        overlay.querySelector(".match-error-message").textContent = getGameRequestError(error);
        document.body.appendChild(overlay);

        overlay.querySelector("#retry-match").addEventListener("click", async event => {
            const button = event.currentTarget;
            button.disabled = true;

            try {
                let snapshot = await getMatchState(matchId);
                if (snapshot.match.player.status === "paused") {
                    snapshot = await postResumeMatch(matchId);
                }

                applyAuthenticatedSnapshot(snapshot);
                overlay.remove();

                if (snapshot.match.player.status === "game_over") showGameOver();
            } catch (retryError) {
                overlay.querySelector(".match-error-message").textContent =
                    getGameRequestError(retryError);
                button.disabled = false;
            }
        });

        overlay.querySelector("#leave-failed-match").addEventListener("click", async () => {
            stopGame();
            await safelyLeaveMatch(matchId);
            overlay.remove();
            onBack?.();
        });
    }

    async function openPauseMenu() {
        if (gameEnded || requestPending || document.querySelector(".pause-overlay, .tour-guide")) return;
        const wasPaused = paused;
        paused = true;

        if (authenticated) {
            requestPending = true;
            try {
                const snapshot = await postPauseMatch(matchId);
                elapsedSeconds = Math.floor(snapshot.match.player.gameTimeMs / 1000);
                timeDisplay.textContent = formatTime(elapsedSeconds);
            } catch (error) {
                paused = wasPaused;
                window.alert(getGameRequestError(error));
                return;
            } finally {
                requestPending = false;
            }
        }

        const overlay = document.createElement("dialog");
        overlay.className = "pause-overlay pause-menu";
        overlay.setAttribute("aria-labelledby", "pause-title");
        overlay.innerHTML = `
            <h2 id="pause-title">${t("paused")}</h2>
            <button class="pause-button" id="resume-game" type="button" autofocus>${t("continue_game")}</button>
            <button class="pause-button" id="restart-game" type="button">${t("restart")}</button>
            <button class="pause-button" id="leave-game" type="button">${t("leave_game")}</button>
        `;

        document.body.appendChild(overlay);
        overlay.querySelector("#resume-game").addEventListener("click", resume);
        overlay.querySelector("#restart-game").addEventListener("click", () => leave(true));
        overlay.querySelector("#leave-game").addEventListener("click", () => leave(false));
        overlay.addEventListener("cancel", event => {
            event.preventDefault();
            void resume();
        });
        overlay.showModal();

        async function resume() {
            if (requestPending || !overlay.open) return;
            if (authenticated) {
                requestPending = true;
                try {
                    const snapshot = await postResumeMatch(matchId);
                    elapsedSeconds = Math.floor(snapshot.match.player.gameTimeMs / 1000);
                    timeDisplay.textContent = formatTime(elapsedSeconds);
                } catch (error) {
                    window.alert(getGameRequestError(error));
                    return;
                } finally {
                    requestPending = false;
                }
            }
            overlay.close();
            overlay.remove();
            paused = false;
            if (!screen.contains(document.activeElement)) pauseButton.focus();
        }

        async function leave(restart) {
            if (requestPending || !overlay.open) return;
            requestPending = true;
            stopGame();
            if (authenticated) await safelyLeaveMatch(matchId);
            overlay.close();
            overlay.remove();
            if (restart) loadClassic(onBack, options);
            else onBack?.();
        }
    }

    function showGameOver(progressionAward = null) {
        if (gameEnded) return;
        gameEnded = true;
        paused = true;
        stopGame();
        playEffect("defeat", .75);

        const overlay = document.createElement("div");
        overlay.className = "game-over-overlay";
        overlay.innerHTML = `
            <section class="game-over-menu" role="dialog" aria-modal="true" aria-labelledby="game-over-title">
                <h2 id="game-over-title">${t("game_over")}</h2>
                ${createProgressionAwardMarkup(progressionAward)}
                <button class="pause-button" id="restart-after-game-over">${t("restart")}</button>
                <button class="pause-button" id="leave-after-game-over">${t("leave_game")}</button>
            </section>
        `;

        document.body.appendChild(overlay);

        overlay.querySelector("#restart-after-game-over").addEventListener("click", () => {
            overlay.remove();
            loadClassic(onBack, options);
        });

        overlay.querySelector("#leave-after-game-over").addEventListener("click", () => {
            overlay.remove();
            onBack?.();
        });
    }

    function createProgressionAwardMarkup(award) {
        if (!award?.progression) return "";
        return `
            <div class="match-xp-award" aria-live="polite">
                <strong>${t("xp_earned").replace("{xp}", String(award.xpAwarded))}</strong>
            </div>
        `;
    }

    function saveGuestState() {
        if (authenticated || gameEnded || !screen.isConnected) return;
        writeGuestMatch({
            mode, theme, wordTarget, board, wordCycle, letterRotationIndex, currentBatch,
            activeBlock, selectedLetterIndex, elapsedSeconds, lives, score,
            gameplayState: { ...gameplayState, lastWordAt: null }, pendingWord, foundWords
        });
    }

    function stopGame() {
        window.removeEventListener("pagehide", saveGuestState);
        clearGuestMatch();
        window.clearInterval(timer);
        window.clearInterval(gravity);
        foundWordsResizeObserver.disconnect();
        boardFitResizeObserver.disconnect();
        if (foundWordsFitFrame !== null) window.cancelAnimationFrame(foundWordsFitFrame);
        if (boardFitFrame !== null) window.cancelAnimationFrame(boardFitFrame);
        clearTouchDrop();
        window.removeEventListener("pointerup", stopTouchAcceleration, true);
        window.removeEventListener("pointercancel", stopTouchAcceleration, true);
        window.removeEventListener("touchend", stopTouchAcceleration, true);
        window.removeEventListener("touchcancel", stopTouchAcceleration, true);
        window.removeEventListener("blur", stopTouchAcceleration);
        document.removeEventListener("keydown", handleKeyboard);
    }

    document.addEventListener("keydown", handleKeyboard);
    pauseButton.addEventListener("click", openPauseMenu);
    if (!authenticated) window.addEventListener("pagehide", saveGuestState);
    let pausedBeforeTour = paused;
    const gameTourOptions = {
        onOpen: () => {
            pausedBeforeTour = paused;
            paused = true;
        },
        onClose: () => {
            paused = pausedBeforeTour;
        }
    };
    document.getElementById("game-tour-button").addEventListener("click", () => {
        startTour("game", gameTourOptions);
    });
    updateFoundWordsCount();
    if (foundWords.length > 0) renderFoundWords();
    renderBoard();
    renderPowerToolbar();
    renderCombo();
    startGridEffects(screen);
    showMobileGestureHint();
    maybeStartTour({ scope: "game", delay: 360, ...gameTourOptions });

    function showMobileGestureHint() {
        const isTouchDevice = window.matchMedia("(hover: none) and (pointer: coarse)").matches;
        const storageKey = "lettering-mobile-gesture-hint-v1";
        let wasShown = false;
        try {
            wasShown = localStorage.getItem(storageKey) === "shown";
            if (!wasShown && isTouchDevice) localStorage.setItem(storageKey, "shown");
        } catch {
            // A dica ainda funciona quando o armazenamento não está disponível.
        }
        if (!isTouchDevice || wasShown) {
            mobileGestureHint.remove();
            return;
        }
        window.setTimeout(() => mobileGestureHint.classList.add("is-leaving"), 4_200);
        window.setTimeout(() => mobileGestureHint.remove(), 4_600);
    }

    const timer = window.setInterval(() => {
        if (!screen.isConnected) {
            window.removeEventListener("pagehide", saveGuestState);
            clearGuestMatch();
            window.clearInterval(timer);
            window.clearInterval(gravity);
            foundWordsResizeObserver.disconnect();
            boardFitResizeObserver.disconnect();
            document.removeEventListener("keydown", handleKeyboard);
            return;
        }

        if (paused) return;

        elapsedSeconds += 1;
        timeDisplay.textContent = formatTime(elapsedSeconds);
        saveGuestState();
        if (gameplayState.comboMultiplier > 0) {
            if (Date.now() > comboExpiresAt) {
                gameplayState.comboMultiplier = 0;
                gameplayState.lastWordAt = null;
            }
            renderCombo();
        }
    }, 1000);

    const gravity = window.setInterval(() => {
        if (!screen.isConnected) return;
        dropBlock();
    }, 700);

    // Ao voltar de um F5, começa pausado para o jogador se situar antes da peça cair.
    if (guestSave) openPauseMenu();
}

const GUEST_MATCH_KEY = "lettering-guest-match-v1";

function readGuestMatch({ mode, theme, wordTarget }) {
    try {
        const saved = JSON.parse(sessionStorage.getItem(GUEST_MATCH_KEY) ?? "null");
        if (!saved || saved.mode !== mode || saved.theme !== theme || saved.wordTarget !== wordTarget) {
            return null;
        }
        const validBoard = Array.isArray(saved.board) && saved.board.length === BOARD_ROWS;
        const validBatch = Array.isArray(saved.currentBatch) && saved.currentBatch.length > 0;
        if (!validBoard || !validBatch || !(saved.lives > 0)) return null;
        return saved;
    } catch {
        return null;
    }
}

function writeGuestMatch(state) {
    try {
        sessionStorage.setItem(GUEST_MATCH_KEY, JSON.stringify(state));
    } catch {
        // Sem armazenamento disponível, a partida só não sobrevive ao F5.
    }
}

function clearGuestMatch() {
    try {
        sessionStorage.removeItem(GUEST_MATCH_KEY);
    } catch {
        // Nada a limpar.
    }
}

function fillBoardFromSaved(board, savedBoard) {
    savedBoard.forEach((row, rowIndex) => {
        for (let column = 0; column < BOARD_COLUMNS; column += 1) {
            const letter = row?.[column];
            board[rowIndex][column] = typeof letter === "string" && /^[A-Z]$/.test(letter) ? letter : null;
        }
    });
}

function createBoardCells() {
    return Array.from(
        { length: BOARD_ROWS * BOARD_COLUMNS },
        () => '<div class="board-cell" role="gridcell"></div>'
    ).join("");
}

function createModeLetterBatch(mode, letterWeights, thematicDictionary, rotationIndex, wordCycle = null, board = []) {
    if (mode === "hardcore") return createLetterBatch(letterWeights);
    if (wordCycle?.activeWords.length) {
        return createCycleLetterBatch(wordCycle, board, letterWeights, pickWeightedLetter);
    }
    if (thematicDictionary.length === 0) {
        return createRotatingLetterBatch(letterWeights, rotationIndex);
    }

    const guide = thematicDictionary[
        Math.floor(Math.random() * thematicDictionary.length)
    ].word;
    const usefulLetters = shuffle([...new Set(guide)]);
    const rotationLetter = [...letterWeights.keys()][rotationIndex % letterWeights.size];
    const batch = [rotationLetter];
    usefulLetters.forEach(letter => {
        if (batch.length < PIECE_SIZE && !batch.includes(letter)) batch.push(letter);
    });
    const guideVowel = [...guide].find(letter => VOWELS.has(letter));

    if (!batch.some(letter => VOWELS.has(letter)) && guideVowel && !batch.includes(guideVowel)) {
        if (batch.length === PIECE_SIZE) batch.pop();
        batch.push(guideVowel);
    }

    const availableLetters = [...letterWeights.keys()];
    while (batch.length < PIECE_SIZE) {
        const candidates = availableLetters.filter(letter => !batch.includes(letter));
        batch.push(pickWeightedLetter(candidates, letterWeights));
    }

    if (!batch.some(letter => VOWELS.has(letter))) {
        const vowels = availableLetters.filter(letter => VOWELS.has(letter));
        batch[batch.length - 1] = vowels[Math.floor(Math.random() * vowels.length)];
    }

    return shuffle(batch);
}

function createRotatingLetterBatch(letterWeights, rotationIndex) {
    const availableLetters = [...letterWeights.keys()];
    const rotationLetter = availableLetters[rotationIndex % availableLetters.length];
    const batch = [rotationLetter];

    if (!VOWELS.has(rotationLetter)) {
        const vowels = availableLetters.filter(letter => VOWELS.has(letter));
        batch.push(vowels[Math.floor(Math.random() * vowels.length)]);
    }

    while (batch.length < PIECE_SIZE) {
        const candidates = availableLetters.filter(letter => !batch.includes(letter));
        batch.push(pickWeightedLetter(candidates, letterWeights));
    }

    return shuffle(batch);
}

function createLetterBatch(letterWeights) {
    const availableLetters = [...letterWeights.keys()];
    const availableVowels = availableLetters.filter(letter => VOWELS.has(letter));
    const requiredVowel = availableVowels[
        Math.floor(Math.random() * availableVowels.length)
    ];
    const batch = [requiredVowel];

    while (batch.length < PIECE_SIZE) {
        const candidates = availableLetters.filter(letter => !batch.includes(letter));
        batch.push(pickWeightedLetter(candidates, letterWeights));
    }

    const shuffledBatch = shuffle(batch);

    // Salvaguardas: todo lote precisa ter quatro letras únicas e uma vogal.
    if (!shuffledBatch.some(letter => VOWELS.has(letter))) {
        shuffledBatch[0] = "A";
    }

    if (new Set(shuffledBatch).size !== PIECE_SIZE) {
        return createLetterBatch(letterWeights);
    }

    return shuffledBatch;
}

function pickWeightedLetter(letters, letterWeights) {
    const totalWeight = letters.reduce(
        (total, letter) => total + letterWeights.get(letter),
        0
    );
    let randomWeight = Math.random() * totalWeight;

    for (const letter of letters) {
        randomWeight -= letterWeights.get(letter);
        if (randomWeight <= 0) return letter;
    }

    return letters.at(-1);
}

function shuffle(letters) {
    const shuffledLetters = [...letters];

    for (let index = shuffledLetters.length - 1; index > 0; index -= 1) {
        const randomIndex = Math.floor(Math.random() * (index + 1));
        [shuffledLetters[index], shuffledLetters[randomIndex]] = [
            shuffledLetters[randomIndex],
            shuffledLetters[index]
        ];
    }

    return shuffledLetters;
}

function createCurrentBatch(letters, selectedIndex) {
    return letters.map((option, index) => `
        <button
            class="current-letter ${index === selectedIndex ? "active" : ""}"
            type="button"
            data-letter-index="${index}"
            aria-pressed="${index === selectedIndex}"
        >
            ${getOptionLetter(option)}
        </button>
    `).join("");
}

function createPowerToolbar(state) {
    const definitions = [
        ["clearRow", "↔", "power_clear_row"],
        ["clearColumn", "↕", "power_clear_column"],
        ["clearLetter", "A×", "power_clear_letter"],
        ["clearAll", "✦", "power_clear_all"]
    ];
    const progress = `
        <div class="power-progress" title="${t("power_progress")}">
            <span>${t("power_progress")}</span>
            <strong>${state.targetWordsTowardPower}/5</strong>
        </div>`;
    return progress + definitions.map(([type, icon, labelKey]) => `
        <button class="power-button"
            type="button" data-power="${type}" ${state.powers[type] < 1 ? "disabled" : ""}
            title="${t(labelKey)}" aria-label="${t(labelKey)}: ${state.powers[type]}">
            <span class="power-icon" aria-hidden="true">${icon}</span>
            <span class="power-count">${state.powers[type]}</span>
        </button>
    `).join("");
}

function formatCombo(multiplier) {
    return multiplier > 0 ? `${multiplier}x` : "—";
}

function createWordCycleMarkup(cycle) {
    if (!cycle?.activeWords?.length) return "";
    const words = [...cycle.activeWords]
        .sort((a, b) => a.dueDrop - b.dueDrop || a.word.localeCompare(b.word));
    return `
        <span class="active-word-cycle-label">${t("round_words")}</span>
        <div class="active-word-cycle-list">
            ${words.map(item => {
                const waiting = item.dueDrop > cycle.dropNumber;
                return `<span class="active-word-chip ${waiting ? "waiting" : "due"}">
                    <strong>${item.word}</strong>
                </span>`;
            }).join("")}
        </div>
    `;
}

function getOptionLetter(option) {
    if (typeof option === "string") return option;
    return option?.letter ?? "";
}

function fillBoardFromCells(board, cells = []) {
    board.forEach(row => row.fill(null));

    cells.forEach(cell => {
        const row = Number(cell.row);
        const column = Number(cell.column);

        if (!Number.isInteger(row) || !Number.isInteger(column)) return;
        if (row < 0 || row >= BOARD_ROWS) return;
        if (column < 0 || column >= BOARD_COLUMNS) return;

        board[row][column] = cell.letter;
    });
}

function updateLivesDisplay(element, lives) {
    element.textContent = String(lives);
    element.parentElement?.setAttribute("aria-label", `${t("lives")}: ${lives}`);
}

function normalizeServerWord(item) {
    const word = String(item.word ?? item.formedWord ?? "").toUpperCase();
    const translations = normalizeLocalizedLists(item.translations, word);

    return {
        word,
        points: Number(item.pointsEarned ?? 0),
        direction: item.direction ?? "horizontal",
        cells: Array.isArray(item.cells)
            ? item.cells.map(cell => cell.row * BOARD_COLUMNS + cell.column)
            : [],
        entry: {
            word,
            translations,
            score: Number(item.pointsEarned ?? item.score ?? 0)
        }
    };
}

async function loadOrCreateAuthenticatedMatch(matchOptions = {}) {
    try {
        return await postMatch(matchOptions);
    } catch (error) {
        if (!(error instanceof ApiRequestError) || error.code !== "ACTIVE_MATCH_EXISTS") {
            throw error;
        }

        const history = await getMatches(50, 0);
        const activeMatch = history.items.find(item =>
            ["in_progress", "waiting"].includes(item.matchStatus)
            && ["playing", "paused"].includes(item.playerStatus)
        );

        if (!activeMatch) throw error;
        if (activeMatch.playerStatus === "paused") {
            return postResumeMatch(activeMatch.id);
        }

        return getMatchState(activeMatch.id);
    }
}

async function safelyLeaveMatch(matchId) {
    try {
        await postLeaveMatch(matchId);
    } catch (error) {
        console.error("Could not leave the authenticated match", error);
    }
}

function getGameRequestError(error) {
    if (!(error instanceof ApiRequestError)) return t("game_request_error");
    if (error.code === "NETWORK_ERROR") return t("server_unavailable");
    if (error.code === "ACTIVE_MATCH_EXISTS") return t("active_match_error");
    if (error.code === "STALE_BOARD_VERSION") return t("stale_match_error");

    return error.message || t("game_request_error");
}

function findBestWord(board, dictionary, placedCell = null) {
    const candidates = [];

    board.forEach((row, rowIndex) => {
        collectLineWords(row, "horizontal", rowIndex, dictionary, candidates);
    });

    for (let column = 0; column < BOARD_COLUMNS; column += 1) {
        const columnLetters = board.map(row => row[column]);
        collectLineWords(columnLetters, "vertical", column, dictionary, candidates);
    }

    candidates.sort((first, second) => {
        const placedIndex = placedCell
            ? placedCell.row * BOARD_COLUMNS + placedCell.column
            : -1;
        const firstUsesPlacedCell = first.cells.includes(placedIndex);
        const secondUsesPlacedCell = second.cells.includes(placedIndex);
        if (firstUsesPlacedCell !== secondUsesPlacedCell) {
            return Number(secondUsesPlacedCell) - Number(firstUsesPlacedCell);
        }
        if (second.word.length !== first.word.length) {
            return second.word.length - first.word.length;
        }

        return second.multiplier - first.multiplier;
    });

    return candidates[0] ?? null;
}

function collectLineWords(letters, direction, line, dictionary, candidates) {
    dictionary.forEach(entry => {
        const word = entry.word.toUpperCase();

        for (let start = 0; start <= letters.length - word.length; start += 1) {
            const section = letters.slice(start, start + word.length);
            if (section.some(letter => !letter)) continue;
            const forwardText = section.join("");
            if (forwardText !== word) continue;

            const cells = Array.from({ length: word.length }, (_, offset) => {
                const position = start + offset;
                return direction === "horizontal"
                    ? line * BOARD_COLUMNS + position
                    : position * BOARD_COLUMNS + line;
            });

            candidates.push({
                word,
                entry,
                direction,
                line,
                cells,
                reading: "forward",
                multiplier: direction === "horizontal" ? 10 : 50
            });
        }
    });
}

function getWordTranslation(entry) {
    const language = getLanguage();
    if (language === "en-US") return entry.word;

    const translation = entry.translations[language]
        ?? entry.translations["pt-BR"]
        ?? entry.word;

    return Array.isArray(translation)
        ? translation.join(" / ")
        : translation;
}

async function loadDictionary(theme = null) {
    try {
        const response = await fetch("script/data/words.json", {
            cache: "no-store"
        });
        if (!response.ok) return [];

        const data = await response.json();
        const words = Array.isArray(data.words) ? data.words : [];
        return normalizeDictionary(theme
            ? words.filter(entry => entry.themes?.includes(theme))
            : words);
    } catch {
        return [];
    }
}

async function loadLetterWeights() {
    try {
        const response = await fetch("script/data/letters.json", {
            cache: "no-store"
        });
        if (!response.ok) throw new Error("Could not load letter weights");

        const data = await response.json();
        const definitions = Array.isArray(data.letters) ? data.letters : [];
        const weights = new Map(
            definitions
                .filter(item => /^[A-Z]$/.test(item.value) && Number.isInteger(item.weight))
                .map(item => [item.value, item.weight])
        );

        if (weights.size !== 26) throw new Error("Invalid letter weights");
        return weights;
    } catch {
        return new Map(
            [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map(letter => [letter, 1])
        );
    }
}

function normalizeDictionary(words) {
    const mergedWords = new Map();

    words.forEach(entry => {
        if (!entry?.word || !entry?.translations) return;

        if (!mergedWords.has(entry.word)) {
            mergedWords.set(entry.word, {
                word: entry.word,
                translations: {},
                score: Number(entry.score ?? entry.word.length * 10)
            });
        }

        const mergedEntry = mergedWords.get(entry.word);

        mergeLocalizedLists(mergedEntry.translations, entry.translations);
        mergedEntry.score = Math.max(mergedEntry.score, Number(entry.score ?? 0));
    });

    return [...mergedWords.values()];
}

function normalizeLocalizedLists(values, fallback = null) {
    if (Array.isArray(values)) {
        return {
            "pt-BR": values,
            "en-US": fallback ? [fallback] : [],
            "es-ES": values
        };
    }

    const normalized = {};
    Object.entries(values ?? {}).forEach(([language, entries]) => {
        normalized[language] = Array.isArray(entries) ? entries : [entries];
    });

    if (fallback && Object.keys(normalized).length === 0) {
        normalized["en-US"] = [fallback];
    }
    return normalized;
}

function mergeLocalizedLists(target, source) {
    const normalized = normalizeLocalizedLists(source);

    Object.entries(normalized).forEach(([language, entries]) => {
        const current = target[language] ?? [];
        entries.forEach(entry => {
            if (!current.includes(entry)) current.push(entry);
        });
        target[language] = current;
    });
}

function formatTime(totalSeconds) {
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
