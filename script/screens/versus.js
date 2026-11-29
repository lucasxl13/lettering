import { setRoute } from "../systems/router.js";
import { getLanguage, t } from "../systems/language.js";
import { startGridEffects } from "../systems/grid-effects.js";
import { applyProgressionAward, checkSession, getSession } from "../systems/auth.js";
import { WS_BASE_URL } from "../config.js";
import { playEffect } from "../systems/audio-player.js";
import { maybeStartTour, startTour } from "../systems/tour-guide.js";
import { setButtonLoading } from "../systems/loading.js";
import { applyHorizontalDrag } from "../systems/touch-drag.js";

const BOARD_ROWS = 10;
const BOARD_COLUMNS = 9;
const PIECE_SIZE = 4;
const VOWELS = new Set(["A", "E", "I", "O", "U"]);

const MAX_RECONNECT_ATTEMPTS = 5;

export async function loadVersus(onBack) {
    window._versusCleanup?.();

    const session = getSession();
    if (!session?.token) {
        window.alert(t("versus_login_required"));
        onBack?.();
        return;
    }
    setRoute("versus");

    const app = document.getElementById("app");
    let socket = null;
    let socketAuthenticated = false;
    let pendingSocketAction = null;
    let pendingSocketButton = null;
    let roomCode = null;
    let isHost = false;
    let opponentUsername = t("opponent");
    let gameStarted = false;
    let gameEnded = false;
    let localStateVersion = 0;
    let opponentStateVersion = -1;
    let matchRandom = Math.random;

    // Game state
    let [dictionary, letterWeights] = await Promise.all([
        loadDictionary(),
        loadLetterWeights()
    ]);

    const board = Array.from({ length: BOARD_ROWS }, () => Array(BOARD_COLUMNS).fill(null));
    const opponentBoard = Array.from({ length: BOARD_ROWS }, () => Array(BOARD_COLUMNS).fill(null));
    let opponentActiveBlock = null;
    let opponentScore = 0;
    let opponentLives = 3;

    let currentBatch = createLetterBatch(letterWeights);
    const activeBlock = { row: 0, column: Math.floor(BOARD_COLUMNS / 2) };
    let selectedLetterIndex = 0;
    let horizontalMovement = 0;
    let score = 0;
    let lives = 3;
    let pendingWord = null;
    let gravityInterval = null;
    let elapsedSeconds = 0;
    let timerInterval = null;
    let activeKeyHandler = null;
    let activeTouchCleanup = null;
    let intentionalClose = false;
    let reconnectAttempts = 0;
    let reconnectTimer = null;

    renderLobby();

    function connectSocket(onOpen, triggerButton = null) {
        if (socket && socket.readyState === WebSocket.OPEN && socketAuthenticated) {
            onOpen?.();
            return;
        }

        pendingSocketAction = onOpen ?? null;
        if (pendingSocketButton && pendingSocketButton !== triggerButton) {
            setButtonLoading(pendingSocketButton, false);
        }
        pendingSocketButton = triggerButton;
        setButtonLoading(pendingSocketButton, true, t("connecting_server"));
        if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;

        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
        intentionalClose = false;
        socket = new WebSocket(WS_BASE_URL);
        socketAuthenticated = false;

        // The token goes in the first message, not the URL, so it never ends up in proxy logs.
        socket.onopen = () => {
            sendWs({ type: "auth", token: session.token });
        };

        socket.onmessage = event => {
            try {
                const message = JSON.parse(event.data);
                handleSocketMessage(message);
            } catch (err) {
                console.error("Versus socket message parse error", err);
            }
        };

        socket.onerror = () => {
            finishSocketLoading();
            // Durante a reconexão automática cada falha já é tratada em onclose.
            if (reconnectAttempts === 0) showRequestError(t("connection_problem"));
        };

        socket.onclose = event => {
            if (event.target !== socket) return;
            finishSocketLoading();
            socketAuthenticated = false;
            updateConnectionStatus(false);
            if (intentionalClose) return;

            // O servidor encerra a partida (W.O.) quando o socket cai, então ela não
            // pode ser retomada: termina aqui em vez de deixar o tabuleiro travado.
            if (gameStarted && !gameEnded) {
                handleMatchOver({ result: "loss", message: t("connection_lost_match") });
            }
            scheduleReconnect();
        };
    }

    function scheduleReconnect() {
        if (!document.querySelector(".versus-screen")) return;
        if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
            showRequestError(t("reconnect_failed"));
            return;
        }
        const delay = Math.min(1000 * 2 ** reconnectAttempts, 10_000);
        reconnectAttempts += 1;
        const label = document.getElementById("connection-label");
        if (label) label.textContent = t("reconnecting");
        reconnectTimer = window.setTimeout(() => {
            reconnectTimer = null;
            if (document.querySelector(".versus-screen")) connectSocket(null);
        }, delay);
    }

    function closeSocket() {
        intentionalClose = true;
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
        socket?.close();
        socket = null;
    }

    function sendWs(payload) {
        if (socket && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify(payload));
        }
    }

    function handleSocketMessage(msg) {
        switch (msg.type) {
            case "authenticated": {
                if (reconnectAttempts > 0) showToast(t("reconnected"));
                reconnectAttempts = 0;
                socketAuthenticated = true;
                updateConnectionStatus(true);
                finishSocketLoading();
                const action = pendingSocketAction;
                pendingSocketAction = null;
                action?.();
                break;
            }

            case "room_created":
                roomCode = msg.code;
                isHost = true;
                renderWaitingRoom(roomCode);
                break;

            case "searching_quick_match":
                renderSearchingQuickMatch();
                break;

            case "match_start":
                roomCode = msg.roomCode;
                isHost = msg.role === "host";
                opponentUsername = msg.opponent?.username || t("opponent");
                if (Array.isArray(msg.initialBatch) && msg.initialBatch.length === 4) {
                    currentBatch = msg.initialBatch;
                }
                matchRandom = createSeededRandom(Number(msg.matchSeed) || Date.now());
                playEffect("match", .6);
                startCountdownAndMatch();
                break;

            case "opponent_state":
                if (Number.isFinite(msg.version) && msg.version <= opponentStateVersion) break;
                if (Number.isFinite(msg.version)) opponentStateVersion = msg.version;
                if (Array.isArray(msg.board)) {
                    for (let r = 0; r < BOARD_ROWS; r++) {
                        for (let c = 0; c < BOARD_COLUMNS; c++) {
                            opponentBoard[r][c] = msg.board[r]?.[c] ?? null;
                        }
                    }
                }
                opponentActiveBlock = msg.activeBlock ?? null;
                if (typeof msg.score === "number") opponentScore = msg.score;
                if (typeof msg.lives === "number") opponentLives = msg.lives;
                renderOpponentBoard();
                break;

            case "opponent_word":
                showToast(`⚔️ ${opponentUsername}: ${msg.word} (+${msg.points})`);
                break;

            case "match_over":
                handleMatchOver(msg);
                break;

            case "progression_awarded":
                applyProgressionAward(msg.award);
                renderProgressionAward(msg.award);
                break;

            case "opponent_disconnected":
                handleMatchOver({
                    result: "win",
                    winner: session.user.username,
                    reason: "forfeit",
                    message: t("opponent_disconnected")
                });
                break;

            case "error":
                showRequestError(msg.message || t("game_request_error"));
                if (msg.code === "MATCH_START_FAILED") renderLobby();
                break;
        }
    }

    /* ======================================================================
       LOBBY RENDERING
       ====================================================================== */

    function renderLobby() {
        cleanupGame();
        gameStarted = false;
        gameEnded = false;
        opponentUsername = t("opponent");
        app.innerHTML = `
            <main class="versus-screen">
                <button class="screen-tour-button" id="versus-tour-button" type="button">${t("help")}</button>
                <section class="versus-lobby">
                    <h2>${t("versus_mode")}</h2>
                    <p class="versus-lobby-description">${t("versus_description")}</p>

                    <div class="versus-lobby-actions">
                        <button class="mode-menu-button primary-mode-button" id="btn-quick-match">
                            ${t("quick_match")}
                        </button>

                        <button class="mode-menu-button" id="btn-create-room">
                            ${t("create_room")}
                        </button>

                        <div class="versus-lobby-divider">OU</div>

                        <div class="join-room-box">
                            <input
                                type="text"
                                class="join-room-input"
                                id="join-room-code"
                                placeholder="ABC123"
                                maxlength="6"
                                autocomplete="off"
                                spellcheck="false"
                            />
                            <button class="mode-menu-button" id="btn-join-room">
                                ${t("join_room")}
                            </button>
                        </div>

                        <button class="mode-menu-button" id="btn-back">
                            ${t("back")}
                        </button>
                    </div>
                </section>
            </main>
        `;

        startGridEffects(document.querySelector(".versus-screen"));

        const quickMatchButton = document.getElementById("btn-quick-match");
        const createRoomButton = document.getElementById("btn-create-room");
        const joinRoomButton = document.getElementById("btn-join-room");

        quickMatchButton.addEventListener("click", () => {
            connectSocket(() => {
                sendWs({ type: "quick_match" });
            }, quickMatchButton);
        });

        createRoomButton.addEventListener("click", () => {
            connectSocket(() => {
                sendWs({ type: "create_room" });
            }, createRoomButton);
        });

        joinRoomButton.addEventListener("click", () => {
            const input = document.getElementById("join-room-code");
            const code = input?.value.trim().toUpperCase();
            if (!code || code.length < 4) {
                window.alert(t("invalid_room_code"));
                return;
            }
            connectSocket(() => {
                sendWs({ type: "join_room", code });
            }, joinRoomButton);
        });

        document.getElementById("btn-back").addEventListener("click", () => {
            closeSocket();
            onBack?.();
        });
        document.getElementById("versus-tour-button").addEventListener("click", () => startTour("versus"));
        maybeStartTour({ scope: "versus", delay: 460 });
    }

    function finishSocketLoading() {
        setButtonLoading(pendingSocketButton, false);
        pendingSocketButton = null;
    }

    function renderWaitingRoom(code) {
        app.innerHTML = `
            <main class="versus-screen">
                <section class="versus-lobby">
                    <h2>${t("room_code")}</h2>
                    <p class="versus-lobby-description">${t("share_room_code")}</p>

                    <div class="versus-room-card">
                        <div class="versus-room-code-display">
                            <span class="versus-room-code" id="display-room-code">${code}</span>
                            <button class="copy-code-btn" id="btn-copy-code">${t("copy_code")}</button>
                        </div>
                    </div>

                    <div class="versus-waiting-pulse">
                        <span class="pulse-dot"></span>
                        <span>${t("waiting_opponent")}</span>
                    </div>

                    <button class="mode-menu-button" id="btn-cancel-room">
                        ${t("back")}
                    </button>
                </section>
            </main>
        `;

        startGridEffects(document.querySelector(".versus-screen"));

        document.getElementById("btn-copy-code").addEventListener("click", async () => {
            try {
                await navigator.clipboard.writeText(code);
                const btn = document.getElementById("btn-copy-code");
                if (btn) btn.textContent = t("code_copied");
                setTimeout(() => {
                    if (btn) btn.textContent = t("copy_code");
                }, 2000);
            } catch {
                window.prompt(t("copy_room_code"), code);
            }
        });

        document.getElementById("btn-cancel-room").addEventListener("click", () => {
            sendWs({ type: "cancel_search" });
            renderLobby();
        });
    }

    function renderSearchingQuickMatch() {
        app.innerHTML = `
            <main class="versus-screen">
                <section class="versus-lobby">
                    <h2>${t("quick_match")}</h2>
                    <div class="versus-waiting-pulse" style="margin: 20px 0;">
                        <span class="pulse-dot"></span>
                        <span>${t("searching_match")}</span>
                    </div>

                    <button class="mode-menu-button" id="btn-cancel-quick">
                        ${t("back")}
                    </button>
                </section>
            </main>
        `;

        startGridEffects(document.querySelector(".versus-screen"));

        document.getElementById("btn-cancel-quick").addEventListener("click", () => {
            sendWs({ type: "cancel_search" });
            renderLobby();
        });
    }

    /* ======================================================================
       MATCH ARENA (GAMEPLAY)
       ====================================================================== */

    function startCountdownAndMatch() {
        cleanupGame();
        gameStarted = true;
        gameEnded = false;
        lives = 3;
        score = 0;
        opponentLives = 3;
        opponentScore = 0;
        opponentActiveBlock = null;
        localStateVersion = 0;
        opponentStateVersion = -1;
        elapsedSeconds = 0;
        pendingWord = null;
        selectedLetterIndex = 0;
        activeBlock.row = 0;
        activeBlock.column = Math.floor(BOARD_COLUMNS / 2);
        board.forEach(row => row.fill(null));
        opponentBoard.forEach(row => row.fill(null));

        app.innerHTML = `
            <main class="versus-screen">
                <div class="versus-toast-container" id="versus-toasts"></div>

                <header class="versus-matchbar">
                    <div class="versus-match-title">
                        <span class="versus-live-dot"></span>
                        <span>1V1 AO VIVO</span>
                    </div>
                    <div class="versus-clock" id="match-timer">00:00</div>
                    <button class="versus-exit" id="btn-leave-match" type="button">${t("leave_game")}</button>
                </header>

                <div class="versus-arena">
                    <!-- PLAYER 1 BOARD -->
                    <section class="versus-player versus-player--you">
                        <header class="versus-player-header">
                            <div class="versus-player-identity">
                                <small>${t("you_label")}</small>
                                <strong>${escapeHtml(session.user.username)}</strong>
                            </div>
                            <div class="versus-player-metrics">
                                <span><small>${t("points_label")}</small><strong id="score">${score}</strong></span>
                                <span><small>${t("lives")}</small><strong id="lives-count">${lives}</strong></span>
                            </div>
                        </header>

                        <div class="versus-board versus-board--you" id="board" role="grid" aria-label="${t("game_board")}">
                            ${createBoardCellsHtml()}
                        </div>
                        <div class="versus-controls">
                            <div>
                                <small>${t("choose_letter")}</small>
                                <div class="current-letter-container" id="current-letter-list" role="group">
                                    ${createCurrentBatchHtml(currentBatch, selectedLetterIndex)}
                                </div>
                            </div>
                            <p class="versus-keyboard-hint"><kbd>A</kbd><kbd>D</kbd> ${t("hint_move")} &nbsp; <kbd>S</kbd> ${t("hint_drop")} &nbsp; <kbd>Q</kbd> ${t("hint_swap")}</p>
                            <p class="versus-touch-hint">${t("versus_touch_hint")}</p>
                        </div>
                    </section>

                    <!-- CENTER VS PANEL -->
                    <aside class="versus-center-panel">
                        <div class="versus-badge">VS</div>
                        <div class="versus-status-indicator">
                            <span class="status-dot-connected" id="connection-dot"></span>
                            <span id="connection-label">${t("online")}</span>
                        </div>
                    </aside>

                    <!-- OPPONENT BOARD -->
                    <section class="versus-player versus-player--opponent">
                        <header class="versus-player-header">
                            <div class="versus-player-identity">
                                <small>${t("opponent_label")}</small>
                                <strong>${escapeHtml(opponentUsername)}</strong>
                            </div>
                            <div class="versus-player-metrics">
                                <span><small>${t("points_label")}</small><strong id="opp-score">${opponentScore}</strong></span>
                                <span><small>${t("lives")}</small><strong id="opp-lives">${opponentLives}</strong></span>
                            </div>
                        </header>

                        <div class="versus-board versus-board--opponent" id="opponent-board" role="grid" aria-label="${escapeHtml(t("board_of").replace("{name}", opponentUsername))}">
                            ${createOpponentCellsHtml()}
                        </div>
                        <div class="opponent-watch-label">${t("live_board")}</div>
                    </section>
                </div>
            </main>
        `;

        startGridEffects(document.querySelector(".versus-screen"));

        // Setup DOM elements
        const boardElement = document.getElementById("board");
        const playerCells = boardElement.querySelectorAll(".board-cell");
        const scoreDisplay = document.getElementById("score");
        const livesDisplay = document.getElementById("lives-count");
        const batchContainer = document.getElementById("current-letter-list");
        const timerDisplay = document.getElementById("match-timer");
        document.getElementById("btn-leave-match").addEventListener("click", leaveVersus);

        renderPlayerBoard();
        renderOpponentBoard();

        // Keyboard inputs
        document.addEventListener("keydown", handleKeyInput);

        // Batch letter click
        batchContainer.addEventListener("click", event => {
            const button = event.target.closest("button[data-letter-index]");
            if (!button || gameEnded) return;
            selectedLetterIndex = Number(button.dataset.letterIndex);
            renderBatch();
            renderPlayerBoard();
            syncState();
        });

        // Touch controls mirror the classic mode on mobile:
        // tap to swap letters, drag horizontally to move, and hold to accelerate.
        let touchStart = null;
        let touchHoldTimeout = null;
        let touchDropInterval = null;
        let lastTouchInteraction = 0;

        function clearTouchDrop() {
            window.clearTimeout(touchHoldTimeout);
            window.clearInterval(touchDropInterval);
            touchHoldTimeout = null;
            touchDropInterval = null;
        }

        function stopTouchAcceleration() {
            clearTouchDrop();
        }

        function vibrate(pattern) {
            if (typeof navigator.vibrate === "function") navigator.vibrate(pattern);
        }

        boardElement.addEventListener("pointerdown", event => {
            if (event.pointerType !== "touch" || gameEnded || touchStart) return;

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
                if (!touchStart || touchStart.moved || gameEnded) return;
                touchStart.accelerated = true;
                dropBlock();
                touchDropInterval = window.setInterval(dropBlock, 180);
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
                clearTouchDrop();
            }

            if (touchStart.axis !== "horizontal") return;
            applyHorizontalDrag(touchStart, event.clientX, moveHorizontally);
        });

        boardElement.addEventListener("pointerup", event => {
            if (event.pointerType !== "touch" || touchStart?.pointerId !== event.pointerId) return;

            const tappedWord = touchStart.wordCell;
            const moved = touchStart.moved;
            const accelerated = touchStart.accelerated;
            clearTouchDrop();
            touchStart = null;

            if (gameEnded || accelerated || moved) return;

            if (tappedWord) {
                confirmWord();
                return;
            }

            selectNextLetter();
        });

        function cancelTouch(event) {
            if (touchStart?.pointerId !== event.pointerId) return;
            clearTouchDrop();
            touchStart = null;
        }
        boardElement.addEventListener("pointercancel", cancelTouch);
        boardElement.addEventListener("lostpointercapture", cancelTouch);

        window.addEventListener("pointerup", stopTouchAcceleration, true);
        window.addEventListener("pointercancel", stopTouchAcceleration, true);
        window.addEventListener("touchend", stopTouchAcceleration, true);
        window.addEventListener("touchcancel", stopTouchAcceleration, true);
        window.addEventListener("blur", stopTouchAcceleration);

        activeTouchCleanup = () => {
            clearTouchDrop();
            touchStart = null;
            window.removeEventListener("pointerup", stopTouchAcceleration, true);
            window.removeEventListener("pointercancel", stopTouchAcceleration, true);
            window.removeEventListener("touchend", stopTouchAcceleration, true);
            window.removeEventListener("touchcancel", stopTouchAcceleration, true);
            window.removeEventListener("blur", stopTouchAcceleration);
        };

        // Board click to confirm pending word
        boardElement.addEventListener("click", event => {
            if (Date.now() - lastTouchInteraction < 700) return;
            if (event.target.closest(".word-match")) {
                confirmWord();
            }
        });

        // Gravity tick (every 700ms)
        gravityInterval = setInterval(() => {
            if (!gameEnded) {
                dropBlock();
            }
        }, 700);

        // Timer
        timerInterval = setInterval(() => {
            if (!gameEnded) {
                elapsedSeconds += 1;
                const m = Math.floor(elapsedSeconds / 60);
                const s = elapsedSeconds % 60;
                timerDisplay.textContent = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
            }
        }, 1000);

        // Initial state sync
        syncState();

        function handleKeyInput(event) {
            if (gameEnded) return;
            const key = event.key.toLowerCase();

            if (key === "arrowleft" || key === "a") {
                moveHorizontally(-1);
                event.preventDefault();
            } else if (key === "arrowright" || key === "d") {
                moveHorizontally(1);
                event.preventDefault();
            } else if (key === "arrowdown" || key === "s") {
                dropBlock();
                event.preventDefault();
            } else if (key === "q") {
                selectNextLetter();
                event.preventDefault();
            } else if (event.code === "Space" && pendingWord) {
                confirmWord();
                event.preventDefault();
            }
        }

        function selectNextLetter() {
            selectedLetterIndex = (selectedLetterIndex + 1) % PIECE_SIZE;
            vibrate(6);
            renderBatch();
            renderPlayerBoard();
            syncState();
        }

        function moveHorizontally(direction, steps = 1, fromTouch = false) {
            if (gameEnded) return 0;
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
            syncState();
            return Math.abs(activeBlock.column - previousColumn);
        }

        function canMove(r, c) {
            return r >= 0 && r < BOARD_ROWS && c >= 0 && c < BOARD_COLUMNS && !board[r][c];
        }

        function dropBlock() {
            if (gameEnded) return;

            const nextRow = activeBlock.row + 1;
            if (canMove(nextRow, activeBlock.column)) {
                const previousRow = activeBlock.row;
                activeBlock.row = nextRow;
                renderPieceMove(previousRow, activeBlock.column);
                syncState();
                return;
            }

            // Lock piece
            const landedRow = activeBlock.row;
            const landedCol = activeBlock.column;
            const letter = currentBatch[selectedLetterIndex];

            board[landedRow][landedCol] = letter;
            playEffect("drop", .55);

            if (landedRow === 0) {
                // Top reached -> Lose life
                lives -= 1;
                playEffect("life", .8);
                livesDisplay.textContent = String(lives);
                board.forEach(row => row.fill(null));
                pendingWord = null;

                if (lives <= 0) {
                    gameEnded = true;
                    cleanupGame();
                    sendWs({ type: "game_over", finalScore: score });
                    return;
                }
            }

            // Generate next batch
            currentBatch = createLetterBatch(letterWeights, matchRandom);
            selectedLetterIndex = 0;
            activeBlock.row = 0;
            activeBlock.column = Math.floor(BOARD_COLUMNS / 2);

            // Check for words
            pendingWord = findBestWord(board, dictionary);

            renderBatch();
            renderPlayerBoard();
            syncState();
        }

        function confirmWord() {
            if (!pendingWord || gameEnded) return;

            const pts = pendingWord.entry?.score ?? (pendingWord.word.length * 10);
            score += pts;
            playEffect("word", .75);
            scoreDisplay.textContent = String(score);

            // Clear cells & apply gravity
            if (pendingWord.direction === "horizontal") {
                board.splice(pendingWord.line, 1);
                board.unshift(Array(BOARD_COLUMNS).fill(null));
            } else {
                board.forEach(row => { row[pendingWord.line] = null; });
            }

            const confirmedWordText = pendingWord.word;
            pendingWord = findBestWord(board, dictionary);

            renderPlayerBoard();
            syncState();

            // Send word event to opponent
            sendWs({
                type: "word_confirmed",
                word: confirmedWordText,
                points: pts
            });
        }

        function syncState() {
            localStateVersion += 1;
            sendWs({
                type: "state_sync",
                version: localStateVersion,
                board: board.map(row => [...row]),
                activeBlock: {
                    row: activeBlock.row,
                    column: activeBlock.column,
                    letter: currentBatch[selectedLetterIndex]
                },
                score,
                lives
            });
        }

        function renderPlayerBoard() {
            playerCells.forEach((_, index) => renderPlayerCell(index));
        }

        function renderPlayerCell(index) {
            const cell = playerCells[index];
            const r = Math.floor(index / BOARD_COLUMNS);
            const c = index % BOARD_COLUMNS;
            const isFalling = r === activeBlock.row && c === activeBlock.column;
            const lockedLetter = board[r][c];

            cell.classList.toggle("falling", isFalling);
            cell.classList.toggle("falling-left", isFalling && horizontalMovement < 0);
            cell.classList.toggle("falling-right", isFalling && horizontalMovement > 0);
            cell.classList.toggle("locked", Boolean(lockedLetter) && !isFalling);
            cell.classList.toggle("word-match", pendingWord?.cells.includes(index) ?? false);

            cell.textContent = isFalling ? currentBatch[selectedLetterIndex] : (lockedLetter || "");
        }

        function renderPieceMove(previousRow, previousColumn) {
            renderPlayerCell(previousRow * BOARD_COLUMNS + previousColumn);
            renderPlayerCell(activeBlock.row * BOARD_COLUMNS + activeBlock.column);
        }

        function renderBatch() {
            batchContainer.innerHTML = createCurrentBatchHtml(currentBatch, selectedLetterIndex);
        }

        activeKeyHandler = handleKeyInput;
        window._versusCleanup = cleanupGame;
    }

    function renderOpponentBoard() {
        const oppGrid = document.getElementById("opponent-board");
        const oppLivesDisplay = document.getElementById("opp-lives");
        const oppScoreDisplay = document.getElementById("opp-score");

        if (oppLivesDisplay) oppLivesDisplay.textContent = String(opponentLives);
        if (oppScoreDisplay) oppScoreDisplay.textContent = String(opponentScore);

        if (!oppGrid) return;
        const cells = oppGrid.querySelectorAll(".opponent-cell");

        cells.forEach((cell, index) => {
            const r = Math.floor(index / BOARD_COLUMNS);
            const c = index % BOARD_COLUMNS;
            const isFalling = opponentActiveBlock && opponentActiveBlock.row === r && opponentActiveBlock.column === c;
            const lockedLetter = opponentBoard[r]?.[c];

            cell.className = "opponent-cell";
            if (isFalling) {
                cell.classList.add("falling");
                cell.textContent = opponentActiveBlock.letter || "";
            } else if (lockedLetter) {
                cell.classList.add("locked");
                cell.textContent = lockedLetter;
            } else {
                cell.textContent = "";
            }
        });
    }

    function showToast(text) {
        const container = document.getElementById("versus-toasts");
        if (!container) return;
        const toast = document.createElement("div");
        toast.className = "versus-toast";
        toast.textContent = text;
        container.appendChild(toast);
        setTimeout(() => toast.remove(), 3000);
    }

    function handleMatchOver(data) {
        gameEnded = true;
        cleanupGame();

        const isWin = data.result === "win" || data.winner === session.user.username;
        const title = isWin ? t("you_won") : t("you_lost");
        const modalClass = isWin ? "victory" : "defeat";
        playEffect(isWin ? "victory" : "defeat", .8);

        const overlay = document.createElement("div");
        overlay.className = "versus-result-overlay";
        overlay.innerHTML = `
            <section class="versus-result-modal ${modalClass}">
                <h2>${title}</h2>
                <p>${escapeHtml(data.message || (isWin ? t("versus_win_message") : t("versus_loss_message")))}</p>

                <div class="versus-result-scores">
                    <div class="versus-score-box">
                        <small>${escapeHtml(t("you_named").replace("{name}", session.user.username))}</small>
                        <strong>${score} ${t("points_short")}</strong>
                    </div>
                    <div class="versus-score-box">
                        <small>${escapeHtml(opponentUsername)}</small>
                        <strong>${opponentScore} ${t("points_short")}</strong>
                    </div>
                </div>

                <div class="versus-xp-slot"></div>

                <button class="mode-menu-button primary-mode-button" id="btn-versus-rematch">
                    ${t("play_again")}
                </button>
                <button class="mode-menu-button" id="btn-versus-leave">
                    ${t("leave_game")}
                </button>
            </section>
        `;

        document.body.appendChild(overlay);

        overlay.querySelector("#btn-versus-rematch").addEventListener("click", () => {
            overlay.remove();
            renderLobby();
        });

        overlay.querySelector("#btn-versus-leave").addEventListener("click", async () => {
            overlay.remove();
            closeSocket();
            await checkSession();
            onBack?.();
        });
    }

    function renderProgressionAward(award) {
        if (!award?.progression) return;
        const slot = document.querySelector(".versus-xp-slot");
        if (!slot) return;
        slot.innerHTML = `
            <div class="versus-xp-award" aria-live="polite">
                <strong>${t("xp_earned").replace("{xp}", String(award.xpAwarded))}</strong>
            </div>
        `;
    }

    function cleanupGame() {
        if (gravityInterval) clearInterval(gravityInterval);
        if (timerInterval) clearInterval(timerInterval);
        gravityInterval = null;
        timerInterval = null;
        if (activeKeyHandler) document.removeEventListener("keydown", activeKeyHandler);
        activeKeyHandler = null;
        activeTouchCleanup?.();
        activeTouchCleanup = null;
    }

    function leaveVersus() {
        cleanupGame();
        gameEnded = true;
        sendWs({ type: "leave_match" });
        closeSocket();
        onBack?.();
    }

    function updateConnectionStatus(connected) {
        const dot = document.getElementById("connection-dot");
        const label = document.getElementById("connection-label");
        if (dot) dot.className = connected ? "status-dot-connected" : "status-dot-disconnected";
        if (label) label.textContent = t(connected ? "online" : "offline");
    }

    function showRequestError(message) {
        if (document.getElementById("versus-toasts")) {
            showToast(message);
            return;
        }
        window.alert(message);
        renderLobby();
    }
}

function createBoardCellsHtml() {
    return Array.from({ length: BOARD_ROWS * BOARD_COLUMNS }, () => `
        <div class="board-cell" role="gridcell"></div>
    `).join("");
}

function createOpponentCellsHtml() {
    return Array.from({ length: BOARD_ROWS * BOARD_COLUMNS }, () => `
        <div class="opponent-cell"></div>
    `).join("");
}

function createCurrentBatchHtml(batch, selectedIndex) {
    return batch.map((letter, index) => `
        <button
            class="current-letter ${index === selectedIndex ? "active" : ""}"
            type="button"
            data-letter-index="${index}"
            aria-pressed="${index === selectedIndex}"
        >
            ${letter}
        </button>
    `).join("");
}

function createLetterBatch(letterWeights, random = Math.random) {
    const letters = [...letterWeights.keys()];
    const vowels = letters.filter(l => VOWELS.has(l));
    const batch = [vowels[Math.floor(random() * vowels.length)]];

    while (batch.length < PIECE_SIZE) {
        const candidates = letters.filter(l => !batch.includes(l));
        batch.push(pickWeightedLetter(candidates, letterWeights, random));
    }

    for (let i = batch.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [batch[i], batch[j]] = [batch[j], batch[i]];
    }

    return batch;
}

function pickWeightedLetter(letters, letterWeights, random = Math.random) {
    const total = letters.reduce((sum, l) => sum + (letterWeights.get(l) || 1), 0);
    let rand = random() * total;
    for (const l of letters) {
        rand -= (letterWeights.get(l) || 1);
        if (rand <= 0) return l;
    }
    return letters[letters.length - 1];
}

function createSeededRandom(seed) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) | 0;
        let value = Math.imul(state ^ (state >>> 15), 1 | state);
        value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
}

function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>'\"]/g, character => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '\"': "&quot;"
    })[character]);
}

function findBestWord(board, dictionary) {
    const candidates = [];
    board.forEach((row, rowIndex) => {
        collectLineWords(row, "horizontal", rowIndex, dictionary, candidates);
    });
    for (let col = 0; col < BOARD_COLUMNS; col++) {
        const colLetters = board.map(row => row[col]);
        collectLineWords(colLetters, "vertical", col, dictionary, candidates);
    }
    candidates.sort((a, b) => b.word.length - a.word.length);
    return candidates[0] ?? null;
}

function collectLineWords(letters, direction, line, dictionary, candidates) {
    dictionary.forEach(entry => {
        const word = entry.word.toUpperCase();
        for (let start = 0; start <= letters.length - word.length; start++) {
            const section = letters.slice(start, start + word.length);
            if (section.some(l => !l)) continue;
            if (section.join("") !== word) continue;

            const cells = Array.from({ length: word.length }, (_, offset) => {
                const pos = start + offset;
                return direction === "horizontal"
                    ? line * BOARD_COLUMNS + pos
                    : pos * BOARD_COLUMNS + line;
            });

            candidates.push({ word, entry, direction, line, cells });
        }
    });
}

async function loadDictionary() {
    try {
        const response = await fetch("script/data/words.json");
        if (!response.ok) return [];
        const data = await response.json();
        return Array.isArray(data.words) ? data.words : [];
    } catch {
        return [];
    }
}

async function loadLetterWeights() {
    try {
        const response = await fetch("script/data/letters.json");
        if (!response.ok) throw new Error();
        const data = await response.json();
        const defs = Array.isArray(data.letters) ? data.letters : [];
        return new Map(defs.map(d => [d.value, d.weight]));
    } catch {
        return new Map([..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map(l => [l, 1]));
    }
}
