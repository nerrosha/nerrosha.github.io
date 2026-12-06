/*
 * Adapted from Pixel Fire by Arlan Marat (https://design.how/vault#pixel-fire).
 * The HTML integration, campfire logs, and ground artwork are original.
 *
 * MIT License
 *
 * Copyright (c) 2026 Arlan Marat
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
(() => {
  "use strict";

  const button = document.querySelector(".campfire");
  const canvas = button.querySelector("canvas");
  const context = canvas.getContext("2d");
  if (!context) return;

  const size = 16;
  const flameLeft = 4;
  const frameInterval = 1000 / 18;
  const stillFrame = 16;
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
    for (let y = 0; y < size; y++) {
      const shift = Math.round(sway * (1 - y / (size - 1)));
      for (let x = 0; x < size; x++) {
        const color = cells[y * size + x];
        if (color) {
          context.fillStyle = palette[color];
          context.fillRect(flameLeft + x + shift, 2 + y, 1, 1);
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
    const lowestVisibleRow = Math.ceil(size * regrowth / 8);
    if (regrowth) regrowth--;
    for (let i = 0; i < cells.length; i++) {
      if (disturbance[i]) {
        disturbance[i]--;
      } else {
        cells[i] = Math.floor(i / size) >= lowestVisibleRow ? source[i] : 0;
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
    setActionLabel("Blow out the campfire");
    draw();
    syncPlayback();
  }

  function setActionLabel(label) {
    button.setAttribute("aria-label", label);
    button.title = label;
  }

  function blowOut() {
    pointer = null;
    disturbance.fill(0);
    if (motion.matches) {
      stillExtinguished = !stillExtinguished;
      if (stillExtinguished) cells.fill(0);
      else cells.set(frames[stillFrame]);
      setActionLabel(stillExtinguished ? "Relight the campfire" : "Blow out the campfire");
    } else {
      cells.fill(0);
      cooldown = 10;
      regrowth = 7;
    }
    draw();
  }

  function moveFlame(event) {
    if (!request || cooldown || regrowth) return;
    const bounds = canvas.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width * canvas.width - flameLeft;
    const y = (event.clientY - bounds.top) / bounds.height * canvas.height - 2;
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
