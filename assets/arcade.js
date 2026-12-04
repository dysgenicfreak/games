const SCORE_KEY = 'canon_vault_hiscore_v1';
const SOUND_KEY = 'canon_vault_sfx_v1';
const NOTES = [261.63, 311.13, 392, 466.16, 523.25, 466.16, 392, 311.13];

export function initArcade({ readStorage, writeStorage, announce }) {
  const canvas = document.getElementById('arcade-canvas');
  const ctx = canvas.getContext('2d');
  const tabAttract = document.getElementById('tab-attract');
  const tabPlay = document.getElementById('tab-minigame');
  const scoreBadge = document.getElementById('crt-score-badge');
  const hintBadge = document.getElementById('crt-hint-text');
  const jumpBtn = document.getElementById('canvas-jump-btn');
  const pauseBtn = document.getElementById('game-pause-btn');
  const restartBtn = document.getElementById('game-restart-btn');
  const sfxBtn = document.getElementById('sfx-toggle-btn');
  const musicBtn = document.getElementById('bgm-toggle-btn');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const W = canvas.width;
  const H = canvas.height;
  const GROUND_Y = 296;

  let active = false;
  let mode = 'attract';
  let frame = 0;
  let lastTime = 0;
  let tick = 0;
  let highScore = Math.max(0, Number(readStorage(SCORE_KEY)) || 0);
  let audio;
  let sfxEnabled = readStorage(SOUND_KEY) === true;
  let musicTimer = null;

  const state = {
    paused: false, gameOver: false, score: 0, speed: 250,
    spawnTimer: 0.85, coinTimer: 1.1,
    player: null, obstacles: [], pickups: [],
    stars: Array.from({ length: 36 }, (_, index) => ({
      x: index * 73 % W,
      y: 22 + index * 41 % 180,
      size: index % 3 === 0 ? 4 : 2,
      speed: 14 + index % 4 * 10,
    })),
  };

  function saveBest() {
    highScore = Math.max(highScore, Number(readStorage(SCORE_KEY)) || 0);
    writeStorage(SCORE_KEY, highScore);
  }

  function updateScoreHud() {
    const pad = (score) => String(Math.floor(score)).padStart(4, '0');
    const text = mode === 'game' ? `Score ${pad(state.score)} · Best ${pad(highScore)}` : `Best ${pad(highScore)}`;
    if (scoreBadge.textContent !== text) scoreBadge.textContent = text;
  }

  async function enableAudio() {
    try {
      const Audio = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      if (!Audio) return false;
      audio ??= new Audio();
      if (audio.state === 'suspended') await audio.resume();
      return audio.state === 'running';
    } catch {
      return false;
    }
  }

  function tone(frequency, duration, waveform, end, volume = 0.055) {
    if (!active || document.hidden || !sfxEnabled || audio?.state !== 'running') return;
    const now = audio.currentTime;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = waveform;
    oscillator.frequency.setValueAtTime(frequency, now);
    if (end) oscillator.frequency.exponentialRampToValueAtTime(end, now + duration);
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(now);
    oscillator.stop(now + duration);
  }

  function stopMusic() {
    clearInterval(musicTimer);
    musicTimer = null;
    musicBtn.setAttribute('aria-pressed', 'false');
  }

  function resetGame() {
    state.paused = false;
    state.gameOver = false;
    state.score = 0;
    state.speed = 250;
    state.spawnTimer = 0.85;
    state.coinTimer = 1.1;
    state.player = { x: 88, y: GROUND_Y - 32, w: 28, h: 32, vy: 0, jumps: 0 };
    state.obstacles = [];
    state.pickups = [];
    pauseBtn.textContent = 'Pause';
    pauseBtn.setAttribute('aria-pressed', 'false');
    pauseBtn.disabled = false;
    hintBadge.textContent = 'Jump over bugs and collect cartridges.';
    lastTime = 0;
    updateScoreHud();
  }

  function setMode(nextMode) {
    if (mode === 'game') saveBest();
    mode = nextMode;
    const playing = mode === 'game';
    canvas.dataset.playing = String(playing);
    tabAttract.setAttribute('aria-pressed', String(!playing));
    tabPlay.setAttribute('aria-pressed', String(playing));
    for (const button of [jumpBtn, pauseBtn, restartBtn]) button.hidden = !playing;
    if (playing) resetGame();
    else hintBadge.textContent = 'Choose Play to start.';
    updateScoreHud();
    render();
    requestFrame();
  }

  function jump() {
    if (mode === 'attract') {
      startGame();
      return;
    }
    if (state.gameOver) {
      resetGame();
      requestFrame();
      return;
    }
    if (!state.paused && state.player.jumps < 2) {
      state.player.vy = -440;
      state.player.jumps += 1;
      tone(220, 0.12, 'square', 540);
    }
  }

  function drawPixelHero(x, y, frame, isHurt) {
    const legOffset = frame % 2 === 0 ? 0 : 4;
    ctx.fillStyle = '#0a201e';
    ctx.fillRect(x + 3, y, 22, 15);
    ctx.fillRect(x + 1, y + 13, 25, 12);
    ctx.fillStyle = isHurt ? '#e65e4e' : '#f0b64e';
    ctx.fillRect(x + 5, y + 2, 18, 11);
    ctx.fillStyle = '#fff5db';
    ctx.fillRect(x + 15, y + 5, 7, 4);
    ctx.fillStyle = '#355f82';
    ctx.fillRect(x + 18, y + 5, 4, 4);
    ctx.fillStyle = '#e9d9b8';
    ctx.fillRect(x + 5, y + 15, 17, 9);
    ctx.fillStyle = '#cf6247';
    ctx.fillRect(x + 1, y + 15, 4, 8);
    ctx.fillStyle = '#142c2a';
    ctx.fillRect(x + 5, y + 24, 7, 8 - legOffset);
    ctx.fillRect(x + 16, y + 24, 7, 4 + legOffset);
  }

  function drawCartPickup(x, y) {
    ctx.fillStyle = '#0a0c18';
    ctx.fillRect(x - 2, y - 2, 22, 24);
    ctx.fillStyle = '#ffb84d';
    ctx.fillRect(x, y, 18, 20);
    ctx.fillStyle = '#38e58d';
    ctx.fillRect(x + 3, y + 4, 12, 7);
    ctx.fillStyle = '#0a0c18';
    ctx.fillRect(x + 4, y + 14, 10, 4);
  }

  function drawBugHazard(x, y, w, h) {
    ctx.fillStyle = '#ff4d6d';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#0a0c18';
    ctx.fillRect(x + 4, y + 6, 6, 6);
    ctx.fillRect(x + w - 10, y + 6, 6, 6);
    ctx.fillStyle = '#f4efe0';
    ctx.fillRect(x + 6, y + 18, w - 12, 4);
  }

  function update(dt) {
    tick += dt;
    if (!motion.matches) {
      for (const star of state.stars) {
        star.x -= star.speed * dt;
        if (star.x < -8) star.x = W + 4;
      }
    }

    if (mode !== 'game' || state.gameOver || state.paused) return;

    state.score += dt * 14;
    state.speed = Math.min(460, state.speed + dt * 6);

    const p = state.player;
    p.vy += 1280 * dt;
    p.y += p.vy * dt;
    if (p.y >= GROUND_Y - p.h) {
      p.y = GROUND_Y - p.h;
      p.vy = 0;
      p.jumps = 0;
    }

    state.spawnTimer -= dt;
    if (state.spawnTimer <= 0) {
      const tall = Math.random() > 0.55;
      state.obstacles.push({
        x: W + 20,
        y: GROUND_Y - (tall ? 42 : 28),
        w: tall ? 24 : 30,
        h: tall ? 42 : 28
      });
      state.spawnTimer = Math.max(0.68, 1.45 - (state.speed - 250) / 360) + Math.random() * 0.45;
    }

    state.coinTimer -= dt;
    if (state.coinTimer <= 0) {
      state.pickups.push({ x: W + 20, y: GROUND_Y - (60 + Math.random() * 88), w: 18, h: 20 });
      state.coinTimer = 1.25 + Math.random() * 1.1;
    }

    state.obstacles = state.obstacles.filter((o) => o.x + o.w > -20);
    for (const o of state.obstacles) {
      o.x -= state.speed * dt;
      if (p.x + 4 < o.x + o.w && p.x + p.w - 4 > o.x && p.y + 4 < o.y + o.h && p.y + p.h > o.y) {
        state.gameOver = true;
        tone(150, 0.22, 'sawtooth', 55);
        highScore = Math.max(highScore, Math.floor(state.score));
        saveBest();
        hintBadge.textContent = `Game over. Score ${Math.floor(state.score)}. Jump or restart to try again.`;
        pauseBtn.disabled = true;
        updateScoreHud();
        return;
      }
    }

    state.pickups = state.pickups.filter((pk) => {
      pk.x -= state.speed * dt;
      const hit = p.x < pk.x + pk.w && p.x + p.w > pk.x && p.y < pk.y + pk.h && p.y + p.h > pk.y;
      if (hit) {
        state.score += 25;
        tone(987.77, 0.12, 'square', 1318.51);
        return false;
      }
      return pk.x + pk.w > -20;
    });

    if (Math.floor(state.score) > highScore) {
      highScore = Math.floor(state.score);
    }
    updateScoreHud();
  }

  function render() {
    ctx.fillStyle = '#102a30';
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = '#f4efe0';
    for (const star of state.stars) {
      ctx.fillRect(Math.floor(star.x), Math.floor(star.y), star.size, star.size);
    }

    const ridgeOffset = motion.matches ? 0 : Math.floor((tick * 35) % 80);
    ctx.fillStyle = '#235044';
    for (let rx = -ridgeOffset; rx < W + 80; rx += 80) {
      ctx.fillRect(rx, GROUND_Y - 46, 52, 46);
      ctx.fillRect(rx + 16, GROUND_Y - 68, 28, 22);
    }

    ctx.fillStyle = '#3f6b50';
    ctx.fillRect(0, GROUND_Y, W, H - GROUND_Y);
    ctx.fillStyle = '#e8b557';
    ctx.fillRect(0, GROUND_Y, W, 6);
    const tileShift = motion.matches ? 0 : Math.floor((tick * (mode === 'game' ? state.speed : 90)) % 32);
    ctx.fillStyle = '#183a31';
    for (let tx = -tileShift; tx < W + 32; tx += 32) {
      ctx.fillRect(tx, GROUND_Y + 14, 16, 6);
    }

    const animFrame = Math.floor(tick * 8);
    if (mode === 'attract') {
      const bob = motion.matches ? 0 : Math.round(Math.sin(tick * 4) * 6);
      drawPixelHero(140, GROUND_Y - 32, animFrame, false);
      drawCartPickup(280, GROUND_Y - 76 + bob);
      drawCartPickup(360, GROUND_Y - 96 - bob);
      drawBugHazard(480, GROUND_Y - 28, 28, 28);
    } else {
      for (const pk of state.pickups) drawCartPickup(Math.floor(pk.x), Math.floor(pk.y));
      for (const o of state.obstacles) drawBugHazard(Math.floor(o.x), Math.floor(o.y), o.w, o.h);
      drawPixelHero(Math.floor(state.player.x), Math.floor(state.player.y), animFrame, state.gameOver);
    }

    if (mode === 'game' && (state.gameOver || state.paused)) {
      ctx.fillStyle = '#0c2523';
      ctx.fillRect(170, 100, 300, 82);
      ctx.strokeStyle = '#e8b557';
      ctx.lineWidth = 4;
      ctx.strokeRect(170, 100, 300, 82);
      ctx.textAlign = 'center';
      ctx.fillStyle = '#fff4db';
      ctx.font = 'bold 22px system-ui';
      ctx.fillText(state.gameOver ? 'GAME OVER' : 'PAUSED', 320, 136);
      ctx.font = '16px system-ui';
      ctx.fillText(state.gameOver ? 'Jump or restart to play again' : 'Choose Resume to continue', 320, 162);
      ctx.textAlign = 'start';
    }
  }
  function shouldAnimate() {
    if (!active || document.hidden) return false;
    if (mode === 'game') return !state.paused && !state.gameOver;
    return !motion.matches;
  }

  function requestFrame() {
    if (frame || !shouldAnimate()) return;
    frame = requestAnimationFrame((time) => {
      frame = 0;
      if (!shouldAnimate()) return;
      const elapsed = lastTime ? Math.min(0.05, (time - lastTime) / 1000) : 0.016;
      lastTime = time;
      update(elapsed);
      render();
      requestFrame();
    });
  }

  function pause(paused) {
    if (mode !== 'game' || state.gameOver || paused === state.paused) return;
    state.paused = paused;
    pauseBtn.textContent = paused ? 'Resume' : 'Pause';
    pauseBtn.setAttribute('aria-pressed', String(paused));
    hintBadge.textContent = paused ? 'Game paused.' : 'Jump over bugs and collect cartridges.';
    lastTime = 0;
    if (paused) saveBest();
    render();
    requestFrame();
  }

  function setActive(nextActive) {
    if (active === nextActive) return;
    active = nextActive;
    if (!active) {
      cancelAnimationFrame(frame);
      frame = 0;
      pause(true);
      stopMusic();
      return;
    }
    lastTime = 0;
    updateScoreHud();
    render();
    requestFrame();
  }

  function startGame() {
    if (sfxEnabled) void enableAudio();
    setMode('game');
    canvas.focus();
  }

  if (!ctx) {
    hintBadge.textContent = 'The arcade needs a browser with canvas support.';
    tabPlay.disabled = true;
    sfxBtn.disabled = true;
    musicBtn.disabled = true;
    return () => {};
  }
  tabAttract.addEventListener('click', () => setMode('attract'));
  tabPlay.addEventListener('click', startGame);
  canvas.addEventListener('pointerdown', jump);
  canvas.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    if ([' ', 'arrowup', 'w'].includes(event.key.toLowerCase())) {
      event.preventDefault();
      jump();
    } else if (event.key.toLowerCase() === 'p') {
      event.preventDefault();
      pause(!state.paused);
    }
  });
  jumpBtn.addEventListener('click', jump);
  pauseBtn.addEventListener('click', () => pause(!state.paused));
  restartBtn.addEventListener('click', startGame);
  sfxBtn.setAttribute('aria-pressed', String(sfxEnabled));
  sfxBtn.addEventListener('click', async () => {
    if (sfxEnabled) {
      sfxEnabled = false;
      stopMusic();
    } else if (await enableAudio()) {
      sfxEnabled = true;
      tone(520, 0.07, 'square', 780);
    } else {
      announce('This browser could not start audio.');
    }
    writeStorage(SOUND_KEY, sfxEnabled);
    sfxBtn.setAttribute('aria-pressed', String(sfxEnabled));
  });
  musicBtn.addEventListener('click', async () => {
    if (musicTimer !== null) {
      stopMusic();
      return;
    }
    if (!await enableAudio()) {
      announce('This browser could not start audio.');
      return;
    }
    if (!active || musicTimer !== null) return;
    sfxEnabled = true;
    writeStorage(SOUND_KEY, true);
    sfxBtn.setAttribute('aria-pressed', 'true');
    musicBtn.setAttribute('aria-pressed', 'true');
    let step = 0;
    musicTimer = setInterval(() => tone(NOTES[step++ % NOTES.length], 0.13, 'triangle', null, 0.032), 185);
  });
  motion.addEventListener('change', () => { if (active) render(); requestFrame(); });
  document.addEventListener('visibilitychange', () => {
    lastTime = 0;
    if (document.hidden) {
      pause(true);
      stopMusic();
    }
    requestFrame();
  });
  window.addEventListener('pagehide', () => { if (mode === 'game') saveBest(); });
  return setActive;
}
