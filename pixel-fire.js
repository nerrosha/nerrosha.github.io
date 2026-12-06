(() => {
  "use strict";

  const button = document.querySelector(".campfire");
  const canvas = button.querySelector("canvas");
  const context = canvas.getContext("2d");
  if (!context) return;

  const size = 16;
  const flameLeft = 4;
  const flameTop = 2;
  const frameInterval = 1000 / 18;
  const stillFrame = 16;
  const regrowthFrames = 10;
  const sparkSize = 4;
  const palette = ["", "#802b26", "#b74827", "#dc692f", "#f38d36", "#ffbb51", "#ffe180", "#fff2bb"];
  const logs = [
    [3, 21, 18, 3, "#483128"], [2, 20, 20, 2, "#6a4531"],
    [4, 19, 6, 2, "#ad7447"], [14, 19, 6, 2, "#ad7447"],
    [7, 18, 10, 2, "#885134"], [9, 18, 6, 1, "#c75b32"],
    [10, 17, 4, 1, "#e98b40"], [4, 20, 3, 1, "#d29660"],
    [17, 20, 3, 1, "#d29660"], [9, 22, 6, 1, "#8e5938"],
  ];

  function seededRandom(seed) {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let value = Math.imul(state ^ (state >>> 15), 1 | state);
      value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeFrames() {
    const random = seededRandom(7);
    const heat = new Float32Array(size * (size + 1));
    const frames = [];
    const threshold = .14;

    for (let step = 0; step < 80; step++) {
      for (let x = 0; x < size; x++) {
        const edge = 1 - Math.abs(x - (size - 1) / 2) / size;
        heat[size * size + x] = Math.min(1, edge * (1.05 + .2 * random()));
      }
      for (let y = 1; y <= size; y++) {
        for (let x = 0; x < size; x++) {
          const target = Math.min(size - 1, Math.max(0, x + Math.round(random() * 2 - 1)));
          heat[(y - 1) * size + target] = Math.max(0, heat[y * size + x] - (.02 + .065 * random()));
        }
      }
      if (step >= 48) {
        frames.push(Uint8Array.from(heat.subarray(0, size * size), heatValue => {
          const level = Math.floor((heatValue - threshold) / (1 - threshold) * (palette.length - 1));
          return heatValue < threshold ? 0 : Math.min(palette.length - 1, 1 + level);
        }));
      }
    }
    return frames;
  }

  const frames = makeFrames();
  const cells = frames[stillFrame].slice();
  const scratch = new Uint8Array(cells.length);
  const disturbance = new Uint8Array(cells.length);
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const listeners = new AbortController();
  let pointer = null;
  let sway = 0;
  let frameIndex = stillFrame;
  let request = 0;
  let lastPaint = 0;
  let cooldown = 0;
  let regrowth = 0;
  let inView = false;
  let stillExtinguished = false;

  function draw() {
    // The fixed 24 × 24 backing store keeps this crisp and independent of DPR.
    context.clearRect(0, 0, canvas.width, canvas.height);
    // Grow the entire flame shape from the embers using nearest-neighbor sampling.
    const drawnSize = size - Math.round((size - sparkSize) * regrowth / regrowthFrames);
    const sampleScale = size / drawnSize;
    const left = flameLeft + Math.floor((size - drawnSize) / 2);
    const top = flameTop + size - drawnSize;
    for (let y = 0; y < drawnSize; y++) {
      const sourceRow = Math.floor((y + .5) * sampleScale) * size;
      const shift = Math.round(sway * (1 - y / (drawnSize - 1)));
      for (let x = 0; x < drawnSize; x++) {
        const sourceColumn = Math.floor((x + .5) * sampleScale);
        const color = cells[sourceRow + sourceColumn];
        if (color) {
          context.fillStyle = palette[color];
          context.fillRect(left + x + shift, top + y, 1, 1);
        }
      }
    }
    for (const [x, y, width, height, color] of logs) {
      context.fillStyle = color;
      context.fillRect(x, y, width, height);
    }
  }

  function advance() {
    const targetSway = pointer ? (pointer.x - size / 2) / (size / 2) * 2 : 0;
    sway += (targetSway - sway) * .28;
    if (cooldown) {
      cooldown--;
      return;
    }

    frameIndex = (frameIndex + 1) % frames.length;
    const source = frames[frameIndex];
    if (regrowth) regrowth--;
    for (let i = 0; i < cells.length; i++) {
      if (disturbance[i]) {
        disturbance[i]--;
      } else {
        cells[i] = source[i];
      }
    }
  }

  function tick(now) {
    if (!lastPaint || now - lastPaint >= frameInterval) {
      advance();
      draw();
      lastPaint = lastPaint ? now - (now - lastPaint) % frameInterval : now;
    }
    request = requestAnimationFrame(tick);
  }

  function stop() {
    cancelAnimationFrame(request);
    request = 0;
    lastPaint = 0;
  }

  function syncPlayback() {
    if (motion.matches || document.hidden || !inView) {
      stop();
    } else if (!request) {
      request = requestAnimationFrame(tick);
    }
  }

  function updateMotionPreference() {
    stop();
    pointer = null;
    sway = cooldown = regrowth = 0;
    stillExtinguished = false;
    frameIndex = stillFrame;
    cells.set(frames[stillFrame]);
    disturbance.fill(0);
    button.setAttribute("aria-label", "Blow out the campfire");
    draw();
    syncPlayback();
  }

  function blowOut() {
    pointer = null;
    disturbance.fill(0);
    if (motion.matches) {
      stillExtinguished = !stillExtinguished;
      if (stillExtinguished) cells.fill(0);
      else cells.set(frames[stillFrame]);
      button.setAttribute("aria-label", stillExtinguished ? "Relight the campfire" : "Blow out the campfire");
    } else {
      cells.fill(0);
      cooldown = 10;
      regrowth = regrowthFrames;
    }
    draw();
  }

  function moveFlame(event) {
    if (!request || cooldown || regrowth) return;
    const bounds = canvas.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width * canvas.width - flameLeft;
    const y = (event.clientY - bounds.top) / bounds.height * canvas.height - flameTop;
    if (x < 0 || x >= size || y < 0 || y >= size) {
      pointer = null;
      return;
    }

    const pushX = pointer ? x - pointer.x : 0;
    const pushY = pointer ? y - pointer.y - 1 : -1;
    const shiftLength = Math.hypot(pushX, pushY) || 1;
    pointer = { x, y };
    scratch.set(cells);
    for (let row = 0; row < size; row++) {
      for (let column = 0; column < size; column++) {
        const source = row * size + column;
        const distance = Math.hypot(x - column - .5, y - row - .5);
        if (!cells[source] || distance >= 2.8) continue;

        const travel = 1 + Math.round((1 - distance / 2.8) * 3);
        const nextX = Math.min(size - 1, Math.max(0, column + Math.round(pushX / shiftLength * travel)));
        const nextY = Math.min(size - 1, Math.max(0, row + Math.round(pushY / shiftLength * travel)));
        const target = nextY * size + nextX;
        if (target === source) continue;
        scratch[source] = 0;
        scratch[target] = Math.min(palette.length - 1, Math.max(scratch[target], cells[source] + 1));
        disturbance[source] = disturbance[target] = 2;
      }
    }
    cells.set(scratch);
    draw();
  }

  const { signal } = listeners;
  const observer = new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    syncPlayback();
  }, { threshold: .2 });
  button.addEventListener("pointermove", moveFlame, { passive: true, signal });
  button.addEventListener("pointerleave", () => { pointer = null; }, { signal });
  button.addEventListener("click", blowOut, { signal });
  motion.addEventListener("change", updateMotionPreference, { signal });
  document.addEventListener("visibilitychange", syncPlayback, { signal });
  window.addEventListener("pageshow", syncPlayback, { signal });
  window.addEventListener("pagehide", event => {
    stop();
    if (!event.persisted) {
      observer.disconnect();
      listeners.abort();
    }
  }, { signal });

  draw();
  button.hidden = false;
  observer.observe(button);
})();
