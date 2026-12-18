// Durações em milissegundos. O ciclo visual não altera as animações do jogo.
const PHASES = [
    { key: 'day', label: 'Dia', duration: 15000 },
    { key: 'dusk', label: 'Entardecer', duration: 8000 },
    { key: 'night', label: 'Noite', duration: 15000 },
    { key: 'dawn', label: 'Amanhecer', duration: 8000 }
];
const CYCLE_DURATION = PHASES.reduce((sum, phase) => sum + phase.duration, 0);
const SCORE_PER_OBSTACLE = 10;
const RECORD_KEY = 'salto-celeste-recorde-v1';

const board = document.querySelector('.game-board');
const player = document.querySelector('.player');
const obstacle = document.querySelector('.obstacle');
const scoreEl = document.querySelector('#score');
const bestEl = document.querySelector('#best');
const phaseEl = document.querySelector('#phase');
const soundButton = document.querySelector('#sound');
const messageTitle = document.querySelector('#message-title');
const messageText = document.querySelector('#message-text');

function readRecord() {
    try {
        const value = Number(localStorage.getItem(RECORD_KEY));
        return Number.isSafeInteger(value) && value > 0 ? value : 0;
    } catch { return 0; }
}

// Áudio sintetizado localmente: melodia, baixo e efeitos autorais.
// Nenhum arquivo externo, nenhum contexto criado sem gesto.
const audio = (() => {
    const melody = [
        72, 76, 79, 76, 74, 77, 81, 77,
        71, 74, 79, 74, 69, 72, 76, 74,
        72, 79, 84, 79, 77, 81, 84, 81,
        76, 79, 83, 79, 74, 77, 76, 71
    ];
    const bass = [48, 50, 43, 45, 48, 53, 52, 55];
    const stepDuration = 0.19;
    let context, master, enabled = true, nextNote = 0, step = 0;
    let pendingEffect = null;
    const voices = new Set();

    function syncButton() {
        const active = enabled && context?.state === 'running';
        soundButton.textContent = !enabled ? 'Som desligado' : active ? 'Som ligado' : 'Ativar som';
        soundButton.setAttribute('aria-pressed', String(active));
    }
    function activate() {
        if (!enabled) return;
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return;
        try {
            if (!context || context.state === 'closed') {
                context = new AudioContext();
                master = context.createGain();
                master.gain.value = 0.45;
                master.connect(context.destination);
                context.onstatechange = syncButton;
                // A silent one-frame buffer primes older WebKit audio engines within the gesture.
                try {
                    const primer = context.createBufferSource();
                    primer.buffer = context.createBuffer(1, 1, 22050);
                    primer.connect(master);
                    primer.onended = () => primer.disconnect();
                    primer.start(0);
                } catch { /* Resume remains available even without the primer. */ }
            }
            // Safari can also report 'interrupted'. Retry on each real gesture.
            if (context.state !== 'running') {
                context.resume().then(() => { flushEffect(); syncButton(); }).catch(syncButton);
            } else {
                flushEffect();
                syncButton();
            }
        } catch { /* O jogo permanece funcional sem áudio. */ }
    }
    function note(pitch, when, duration, gain, type = 'square', group = 'effect') {
        if (!enabled || !context || context.state !== 'running') return;
        const oscillator = context.createOscillator();
        const envelope = context.createGain();
        oscillator.type = type;
        oscillator.frequency.value = 440 * 2 ** ((pitch - 69) / 12);
        envelope.gain.setValueAtTime(0.001, when);
        envelope.gain.exponentialRampToValueAtTime(gain, when + 0.009);
        envelope.gain.exponentialRampToValueAtTime(0.001, when + duration);
        oscillator.connect(envelope);
        envelope.connect(master);
        const voice = { oscillator, envelope, group };
        voices.add(voice);
        oscillator.onended = () => {
            oscillator.disconnect();
            envelope.disconnect();
            voices.delete(voice);
        };
        oscillator.start(when);
        oscillator.stop(when + duration + 0.01);
    }
    function stop(group) {
        if (!group || group === 'effect') pendingEffect = null;
        for (const voice of voices) {
            if (!group || voice.group === group) {
                try { voice.oscillator.stop(); } catch {}
            }
        }
        if (!group || group === 'music') { nextNote = 0; step = 0; }
    }
    function tick() {
        if (!enabled || !context || context.state !== 'running') return;
        flushEffect();
        const now = context.currentTime;
        if (!nextNote || nextNote < now - 0.15) nextNote = now + 0.02;
        while (nextNote < now + 0.11) {
            note(melody[step % melody.length], nextNote, 0.13, 0.14, 'square', 'music');
            if (step % 4 === 0) note(bass[Math.floor(step / 4) % bass.length], nextNote, 0.30, 0.18, 'triangle', 'music');
            step++;
            nextNote += stepDuration;
        }
    }
    function flushEffect() {
        if (!enabled || !context || context.state !== 'running' || !pendingEffect) return;
        const { name, time } = pendingEffect;
        pendingEffect = null;
        if (performance.now() - time < 500) effect(name);
    }
    function effect(name) {
        if (!enabled) return;
        if (!context || context.state !== 'running') {
            pendingEffect = { name, time: performance.now() };
            return;
        }
        const patterns = { jump: [62, 69, 77], score: [76, 81, 84], over: [67, 63, 57, 48] };
        const notes = patterns[name];
        if (!notes) return;
        const gap = name === 'over' ? 0.115 : 0.055;
        notes.forEach((pitch, i) => note(pitch, context.currentTime + 0.01 + i * gap, gap + 0.04, 0.28, 'square'));
    }
    function toggle() {
        // A first explicit tap should unlock the audio, not mute it.
        if (enabled && context?.state !== 'running') { activate(); return; }
        enabled = !enabled;
        if (enabled) activate(); else stop();
        syncButton();
    }
    return { activate, tick, effect, stop, toggle };
})();

let isGameOver = false;
let running = false;
let loop = null;
let jumpTimeout = null;
let startedAt = 0;
let previousObstaclePosition = 0;
let score = 0;
let best = readRecord();
let previousSecond = 0;

bestEl.textContent = best;

function setPhase(elapsed) {
    let time = elapsed % CYCLE_DURATION;
    for (const phase of PHASES) {
        if (time < phase.duration) {
            if (board.dataset.phase !== phase.key) {
                board.dataset.phase = phase.key;
                phaseEl.textContent = phase.label;
            }
            return;
        }
        time -= phase.duration;
    }
}

function addScore(amount) {
    score += amount;
    scoreEl.textContent = score;
    if (score > best) {
        best = score;
        bestEl.textContent = best;
        try { localStorage.setItem(RECORD_KEY, String(best)); } catch {}
    }
}

function jump() {
    if (!running || isGameOver || player.classList.contains('jump')) return;
    player.classList.add('jump');
    audio.effect('jump');
    jumpTimeout = setTimeout(() => {
        player.classList.remove('jump');
        jumpTimeout = null;
    }, 500);
}

function endGame(obstaclePosition, playerPosition) {
    if (!running) return;
    isGameOver = true;
    running = false;
    clearInterval(loop);
    loop = null;
    clearTimeout(jumpTimeout);
    jumpTimeout = null;
    obstacle.style.animation = 'none';
    obstacle.style.left = obstaclePosition + 'px';
    player.style.animation = 'none';
    player.style.bottom = playerPosition + 'px';
    player.classList.remove('jump');
    board.dataset.state = 'over';
    messageTitle.textContent = 'Game Over';
    messageText.textContent = 'Pressione uma tecla ou toque no cenário para tentar novamente.';
    audio.stop();
    audio.effect('over');
}

function update() {
    if (!running) return;
    const obstaclePosition = obstacle.offsetLeft;
    const playerPosition = parseFloat(window.getComputedStyle(player).bottom);

    // Mesma área de colisão, altura e duração de salto do código original.
    const scale = obstacle.offsetWidth / 80 || 1;
    if (obstaclePosition <= 120 * scale && obstaclePosition > 0 && playerPosition < 80 * scale) {
        endGame(obstaclePosition, playerPosition);
        return;
    }
    const elapsed = performance.now() - startedAt;
    const second = Math.floor(elapsed / 1000);
    if (second > previousSecond) {
        addScore(second - previousSecond);
        previousSecond = second;
    }
    if (previousObstaclePosition > 0 && obstaclePosition <= 0) {
        addScore(SCORE_PER_OBSTACLE);
        audio.effect('score');
    }
    previousObstaclePosition = obstaclePosition;
    setPhase(elapsed);
    audio.tick();
}

function resetGame() {
    clearInterval(loop);
    clearTimeout(jumpTimeout);
    jumpTimeout = null;
    audio.stop();
    running = false;
    board.dataset.state = 'ready';
    player.classList.remove('jump');
    player.removeAttribute('style');
    obstacle.removeAttribute('style');
    // Reinicia as animações CSS sem recarregar a página nem registrar eventos.
    void obstacle.offsetWidth;
    score = 0;
    previousSecond = 0;
    scoreEl.textContent = score;
    bestEl.textContent = best;
    setPhase(0);
    isGameOver = false;
    board.dataset.state = 'running';
    startedAt = performance.now();
    previousObstaclePosition = obstacle.offsetLeft;
    running = true;
    loop = setInterval(update, 10);
}

function interact(event) {
    if (event.type === 'keydown') {
        if (event.repeat || event.ctrlKey || event.altKey || event.metaKey ||
            ['Tab', 'Escape', 'Shift', 'Control', 'Alt', 'Meta'].includes(event.key) ||
            event.target.closest('button')) return;
        if ([' ', 'ArrowUp', 'ArrowDown'].includes(event.key)) event.preventDefault();
    } else if (event.target.closest('button') || (event.button !== undefined && event.button !== 0)) return;
    // Touch activation is completed on pointerup/click, not pointerdown.
    if (event.type === 'keydown' || !event.pointerType || event.pointerType === 'mouse') audio.activate();
    if (!running) {
        resetGame();
        return;
    }
    jump();
}

document.addEventListener('keydown', interact);
board.addEventListener('pointerdown', interact);
// Unlock only the audio here: gameplay remains on pointerdown.
function unlockAudio(event) {
    if (!event.target.closest('button') && (event.button === undefined || event.button === 0)) audio.activate();
}
board.addEventListener('pointerup', unlockAudio);
board.addEventListener('touchend', unlockAudio, { passive: true });
board.addEventListener('click', unlockAudio);
soundButton.addEventListener('click', () => {
    audio.toggle();
    soundButton.blur();
});
