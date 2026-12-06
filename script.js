(() => {
  'use strict';

  /**
   * Easily configurable timeline & media settings.
   * All audioTimeline values are in seconds relative to when audio.mp3 begins playing.
   */
  const CONFIG = {
    portraitSources: ['./Her.webp', './IMG_0621.webp'],
    whatsappUrl: 'https://wa.me/919339051837',
    portraitAnimationMs: 8500, // 5-stage particle assembly duration
    crop: {
      x: 0.11, // Face-focused crop preserving original proportions
      y: 0.175,
      w: 0.78,
      h: 0.56
    },
    audioTimeline: {
      revealSentenceAt: 0.35,       // Reveal "Tera mera pyaar amar"
      strikeThroughAt: 3.10,        // Draw crimson strike-through across "Tera mera"
      strikeThroughDuration: 0.85,  // Strike-through drawing duration
      correctionWriteAt: 4.10,      // Slowly handwrite "Tere liye mera" above
      correctionWriteDuration: 1.90,// Handwriting reveal duration
      correctedHoldSeconds: 5.00    // Keep corrected composition visible (~5s)
    },
    closingText: 'Intezar toh tera hi rahega,\naana na aana wo teri marzi.'
  };

  const dom = {
    ambientLight: document.getElementById('ambient-light'),
    muteBtn: document.getElementById('mute-btn'),
    portraitScene: document.getElementById('portrait-scene'),
    portraitFrame: document.getElementById('portrait-frame'),
    canvas: document.getElementById('portrait-canvas'),
    portraitError: document.getElementById('portrait-error'),
    privateBtn: document.getElementById('private-btn'),
    letterScene: document.getElementById('letter-scene'),
    letterLine: document.getElementById('letter-line'),
    strikeTarget: document.getElementById('strike-target'),
    strikePath: document.getElementById('strike-path'),
    correctionText: document.getElementById('correction-text'),
    questionScene: document.getElementById('question-scene'),
    btnYes: document.getElementById('btn-yes'),
    btnNo: document.getElementById('btn-no'),
    closingScene: document.getElementById('closing-scene'),
    closingMessage: document.getElementById('closing-message'),
    audio: document.getElementById('bg-audio')
  };

  const prefersReducedMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const state = {
    stage: 'opening', // 'opening' | 'ready' | 'letter' | 'question' | 'closing' | 'error'
    image: null,
    imageLoaded: false,
    audioAvailable: true,
    audioStarted: false,
    audioEndedCount: 0,
    audioStartPerf: 0,
    lastAudioTime: 0,
    portraitComplete: false,
    portraitRafId: 0,
    letterRafId: 0,
    typingTimerId: 0,
    resizeTimerId: 0
  };

  // Offscreen canvases for pixel preprocessing and completed portrait caching
  const sampleCanvas = document.createElement('canvas');
  const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  const settledCanvas = document.createElement('canvas');
  const settledCtx = settledCanvas.getContext('2d');

  // Quantized tonal palette: photographic grayscale-silver + subtle icy-blue highlights
  const TONE_BUCKETS = 24;
  const PALETTE_RGBA = buildTonePalette();

  let portraitModel = {
    cssW: 0,
    cssH: 0,
    dpr: 1,
    allParticles: [],
    movingParticles: [],
    sprites: [],
    startTime: 0
  };

  /* =========================================================
     UTILITIES & TONAL PALETTE
     ========================================================= */
  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }

  function easeOutCubic(t) {
    const inv = 1 - t;
    return 1 - inv * inv * inv;
  }

  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function seededHash(a, b) {
    const h = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
    return h - Math.floor(h);
  }

  function buildTonePalette() {
    const list = [];
    // Buckets 0..19: accurate grayscale with cool silver undertone
    for (let i = 0; i < 20; i++) {
      const t = i / 19;
      const base = Math.round(62 + t * 190);
      const r = clamp(base - 4, 0, 255);
      const g = clamp(base - 1, 0, 255);
      const b = clamp(base + 6, 0, 255);
      const alpha = (0.34 + t * 0.66).toFixed(3);
      list.push(`rgba(${r}, ${g}, ${b}, ${alpha})`);
    }
    // Buckets 20..23: subtle icy-blue and luminous silver highlights
    list.push('rgba(202, 224, 248, 0.90)');
    list.push('rgba(220, 236, 255, 0.94)');
    list.push('rgba(238, 247, 255, 0.98)');
    list.push('rgba(252, 254, 255, 1.00)');
    return list;
  }

  function createParticleSprites(dpr, maxPhysRadius) {
    const spriteSize = Math.max(6, Math.ceil(maxPhysRadius * 2 + 2));
    const half = spriteSize / 2;
    const sprites = new Array(TONE_BUCKETS);

    for (let i = 0; i < TONE_BUCKETS; i++) {
      const c = document.createElement('canvas');
      c.width = spriteSize;
      c.height = spriteSize;
      const sctx = c.getContext('2d');
      sctx.fillStyle = PALETTE_RGBA[i];
      sctx.beginPath();
      sctx.arc(half, half, Math.max(0.75, maxPhysRadius * 0.85), 0, Math.PI * 2);
      sctx.fill();
      sprites[i] = c;
    }
    return { sprites, spriteSize, half };
  }

  /* =========================================================
     ERROR HANDLING (file:// SECURITY & IMAGE LOAD DIAGNOSTICS)
     ========================================================= */
  function showPortraitError(htmlMessage) {
    state.stage = 'error';
    if (state.portraitRafId) {
      cancelAnimationFrame(state.portraitRafId);
      state.portraitRafId = 0;
    }
    dom.canvas.style.display = 'none';
    dom.privateBtn.style.display = 'none';
    dom.portraitError.innerHTML = htmlMessage;
    dom.portraitError.hidden = false;
  }

  function showLocalServerGuidance() {
    showPortraitError(
      'This experience samples pixels from the photograph using HTML5 Canvas, ' +
      'which browsers block when opened directly via <code>file://</code>.<br><br>' +
      'Open this folder in a terminal and run:<br>' +
      '<code>python -m http.server 8000</code><br>' +
      'Then open <code>http://localhost:8000</code> in your browser.'
    );
  }

  /* =========================================================
     IMAGE PREPROCESSING: SUBJECT MASK, GAMMA, ACE, SHARPENING
     ========================================================= */
  function separableBoxBlur(src, width, height, radius) {
    const temp = new Float32Array(width * height);
    const dst = new Float32Array(width * height);
    const invWindow = 1 / (radius * 2 + 1);

    // Horizontal pass
    for (let y = 0; y < height; y++) {
      const rowOffset = y * width;
      let sum = src[rowOffset] * radius;
      for (let x = 0; x <= radius; x++) {
        sum += src[rowOffset + Math.min(x, width - 1)];
      }
      for (let x = 0; x < width; x++) {
        temp[rowOffset + x] = sum * invWindow;
        const addIdx = Math.min(x + radius + 1, width - 1);
        const remIdx = Math.max(x - radius, 0);
        sum += src[rowOffset + addIdx] - src[rowOffset + remIdx];
      }
    }

    // Vertical pass
    for (let x = 0; x < width; x++) {
      let sum = temp[x] * radius;
      for (let y = 0; y <= radius; y++) {
        sum += temp[Math.min(y, height - 1) * width + x];
      }
      for (let y = 0; y < height; y++) {
        dst[y * width + x] = sum * invWindow;
        const addRow = Math.min(y + radius + 1, height - 1) * width + x;
        const remRow = Math.max(y - radius, 0) * width + x;
        sum += temp[addRow] - temp[remRow];
      }
    }

    return dst;
  }

  function preprocessPortraitPixels(img) {
    const natW = img.naturalWidth;
    const natH = img.naturalHeight;

    const cropX = Math.round(natW * CONFIG.crop.x);
    const cropY = Math.round(natH * CONFIG.crop.y);
    const cropW = Math.round(natW * CONFIG.crop.w);
    const cropH = Math.round(natH * CONFIG.crop.h);
    const cropAspect = cropW / cropH;

    // High-resolution preprocessing grid (preserving exact crop aspect ratio)
    const w = 480;
    const h = Math.round(w / cropAspect);

    sampleCanvas.width = w;
    sampleCanvas.height = h;
    sampleCtx.clearRect(0, 0, w, h);
    sampleCtx.drawImage(img, cropX, cropY, cropW, cropH, 0, 0, w, h);

    // Will throw SecurityError if opened via file:// due to tainted canvas
    const rgba = sampleCtx.getImageData(0, 0, w, h).data;
    const total = w * h;

    const lumRaw = new Float32Array(total);
    const lumGamma = new Float32Array(total);
    const rawMask = new Float32Array(total);
    const coreFaceProtect = new Uint8Array(total);

    for (let y = 0; y < h; y++) {
      const cy = y / (h - 1);
      for (let x = 0; x < w; x++) {
        const cx = x / (w - 1);
        const idx = y * w + x;
        const p = idx * 4;

        const r = rgba[p];
        const g = rgba[p + 1];
        const b = rgba[p + 2];
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        lumRaw[idx] = lum;

        // Shadow detail recovery via gamma correction
        lumGamma[idx] = Math.pow(lum, 0.74);

        // Subject silhouette mask: prioritize face, hair, hand, jewellery & upper-body saree
        const headDist = Math.hypot((cx - 0.485) / 0.22, (cy - 0.265) / 0.22);
        const coreDist = Math.hypot((cx - 0.472) / 0.155, (cy - 0.275) / 0.155);
        const faceFeatureDist = Math.hypot((cx - 0.472) / 0.175, (cy - 0.305) / 0.21);

        if (coreDist <= 1.0) {
          coreFaceProtect[idx] = 1;
        }

        let inTorso = 0;
        if (cy >= 0.34) {
          const t = clamp((cy - 0.34) / 0.66, 0, 1);
          const centerX = 0.49 + t * 0.04;
          const halfW = 0.21 + t * 0.27;
          const dTorso = Math.abs(cx - centerX) / halfW;
          inTorso = dTorso <= 1.0 ? clamp(1 - Math.max(0, dTorso - 0.82) * 5.0, 0, 1) : 0;
        }

        let mask = Math.max(
          headDist <= 1.0 ? clamp(1 - Math.max(0, headDist - 0.78) * 4.2, 0, 1) : 0,
          inTorso
        );

        // Suppress distracting architectural pillars, iron gate & bright yellow garlands
        if (!coreFaceProtect[idx]) {
          const isCreamPillar =
            lum > 0.48 &&
            (r - b) < 38 &&
            Math.abs(r - g) < 28 &&
            cy < 0.72 &&
            (cx < 0.29 || cx > 0.70);

          const isYellowGarland =
            r > 130 && g > 100 && b < 72 && cy < 0.38 && cx > 0.62;

          const isDarkArchway =
            lum < 0.13 && cy < 0.44 && faceFeatureDist > 1.05;

          const isGateSlats =
            cy < 0.56 && cx > 0.69 && (lum < 0.20 || (r - b) < 25);

          if (isCreamPillar || isYellowGarland || isDarkArchway || isGateSlats) {
            mask *= 0.04;
          }
        } else {
          mask = 1.0;
        }

        // Gentle bottom vignette so upper-body saree tapers cleanly into black
        if (cy > 0.90) {
          mask *= clamp(1 - (cy - 0.90) / 0.10 * 0.45, 0.55, 1);
        }

        rawMask[idx] = mask;
      }
    }

    // Soften subject mask edges for natural studio-portrait isolation
    const smoothMask = separableBoxBlur(rawMask, w, h, 5);
    for (let i = 0; i < total; i++) {
      if (coreFaceProtect[i]) smoothMask[i] = 1.0;
    }

    // Adaptive contrast enhancement (local mean normalization)
    const localMean = separableBoxBlur(lumGamma, w, h, 16);
    const ace = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      const boosted = lumGamma[i] + 0.44 * (lumGamma[i] - localMean[i]);
      ace[i] = clamp(boosted, 0, 1);
    }

    // Subtle 3x3 sharpening + Sobel edge magnitude
    const blur3 = separableBoxBlur(ace, w, h, 1);
    const tone = new Float32Array(total);
    const edgeMag = new Float32Array(total);

    for (let y = 0; y < h; y++) {
      const ym1 = y > 0 ? y - 1 : 0;
      const yp1 = y < h - 1 ? y + 1 : h - 1;
      for (let x = 0; x < w; x++) {
        const xm1 = x > 0 ? x - 1 : 0;
        const xp1 = x < w - 1 ? x + 1 : w - 1;
        const idx = y * w + x;

        const sharp = clamp(ace[idx] + 0.36 * (ace[idx] - blur3[idx]), 0, 1);

        const tl = ace[ym1 * w + xm1];
        const tc = ace[ym1 * w + x];
        const tr = ace[ym1 * w + xp1];
        const ml = ace[y * w + xm1];
        const mr = ace[y * w + xp1];
        const bl = ace[yp1 * w + xm1];
        const bc = ace[yp1 * w + x];
        const br = ace[yp1 * w + xp1];

        const gx = (tr + 2 * mr + br) - (tl + 2 * ml + bl);
        const gy = (bl + 2 * bc + br) - (tl + 2 * tc + tr);
        edgeMag[idx] = clamp(Math.hypot(gx, gy) * 0.48, 0, 1);

        // Preserve smooth midtones and shadows without clipping highlights
        const maskedTone = sharp * smoothMask[idx];
        tone[idx] = maskedTone;
      }
    }

    return { w, h, cropAspect, tone, edgeMag, smoothMask };
  }

  /* =========================================================
     HIGH-DEFINITION PARTICLE PORTRAIT GENERATION & RENDERING
     ========================================================= */
  function computeViewportPortraitBox(cropAspect) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const compactLandscape = vh < 520 && vw > vh;

    const horizontalPad = vw <= 480 ? 20 : 48;
    const reservedCtaHeight = compactLandscape ? 78 : 112;

    const maxW = Math.max(180, vw - horizontalPad);
    const maxH = Math.max(220, vh - reservedCtaHeight);

    let cssW;
    let cssH;
    if (maxW / maxH > cropAspect) {
      cssH = Math.floor(maxH);
      cssW = Math.floor(cssH * cropAspect);
    } else {
      cssW = Math.floor(maxW);
      cssH = Math.floor(cssW / cropAspect);
    }

    return { cssW, cssH };
  }

  function getTargetParticleBudget(cssW) {
    const cores = navigator.hardwareConcurrency || 4;
    const perfScale = cores <= 2 ? 0.72 : 1.0;

    let baseBudget;
    if (cssW <= 340) {
      baseBudget = 36000;
    } else if (cssW <= 440) {
      baseBudget = 48000;
    } else if (cssW <= 560) {
      baseBudget = 64000;
    } else {
      baseBudget = 88000;
    }
    return Math.round(baseBudget * perfScale);
  }

  function sampleBilinear(arr, w, h, nx, ny) {
    const fx = clamp(nx * (w - 1), 0, w - 1.001);
    const fy = clamp(ny * (h - 1), 0, h - 1.001);
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const i00 = y0 * w + x0;
    const i10 = i00 + 1;
    const i01 = i00 + w;
    const i11 = i01 + 1;

    const top = arr[i00] + (arr[i10] - arr[i00]) * tx;
    const bot = arr[i01] + (arr[i11] - arr[i01]) * tx;
    return top + (bot - top) * ty;
  }

  function selectToneBucket(val, edgeVal, isFacialCore, seed) {
    if (val > 0.74 && (edgeVal > 0.20 || seed > 0.62)) {
      if (val > 0.90) return 23;
      if (val > 0.82) return 22;
      return isFacialCore ? 21 : 20;
    }
    return clamp(Math.round(val * 19), 0, 19);
  }

  function buildPortraitModel(preserveProgress) {
    if (!state.imageLoaded || !state.image) return;

    let processed;
    try {
      processed = preprocessPortraitPixels(state.image);
    } catch (err) {
      if (
        window.location.protocol === 'file:' ||
        (err && (err.name === 'SecurityError' || /tainted|cross-origin/i.test(err.message || '')))
      ) {
        showLocalServerGuidance();
      } else {
        showPortraitError('Unable to read image pixels for rendering. Please refresh or serve via HTTP.');
      }
      return;
    }

    const { w: srcW, h: srcH, cropAspect, tone, edgeMag, smoothMask } = processed;
    const { cssW, cssH } = computeViewportPortraitBox(cropAspect);
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    dom.canvas.style.width = `${cssW}px`;
    dom.canvas.style.height = `${cssH}px`;
    dom.canvas.width = Math.round(cssW * dpr);
    dom.canvas.height = Math.round(cssH * dpr);

    settledCanvas.width = dom.canvas.width;
    settledCanvas.height = dom.canvas.height;
    settledCtx.setTransform(1, 0, 0, 1, 0, 0);
    settledCtx.clearRect(0, 0, settledCanvas.width, settledCanvas.height);

    const budget = getTargetParticleBudget(cssW);
    // Reserve ~76% of budget for uniform jittered base layer, ~24% for adaptive facial/edge refinement
    const baseTarget = Math.round(budget * 0.76);
    const estimatedActiveRatio = 0.68;
    const baseTotalCells = baseTarget / estimatedActiveRatio;

    const cols = Math.max(130, Math.round(Math.sqrt(baseTotalCells * cropAspect)));
    const rows = Math.max(170, Math.round(cols / cropAspect));
    const cellW = cssW / cols;
    const cellH = cssH / rows;

    const baseRadiusCss = clamp(cellW * 0.56, 0.62, 1.32);
    const detailRadiusCss = clamp(baseRadiusCss * 0.72, 0.55, 0.96);
    const maxPhysRadius = baseRadiusCss * 1.12 * dpr;
    const spriteBank = createParticleSprites(dpr, maxPhysRadius);

    const particles = [];
    const totalMs = CONFIG.portraitAnimationMs;

    function createParticle(nx, ny, radiusCss, isDetailPass, r1, r2, r3) {
      const maskVal = sampleBilinear(smoothMask, srcW, srcH, nx, ny);
      if (maskVal < 0.06) return;

      const tVal = sampleBilinear(tone, srcW, srcH, nx, ny);
      if (tVal < 0.032) return;

      const eVal = sampleBilinear(edgeMag, srcW, srcH, nx, ny);
      const txCss = nx * cssW;
      const tyCss = ny * cssH;

      // Facial zone & eye/mouth/hand core arrive in Stage 3 (before outer detail Stage 4)
      const faceDist = Math.hypot((nx - 0.475) / 0.18, (ny - 0.305) / 0.22);
      const isFacialCore = faceDist <= 1.0;

      // Tonal radius modulation keeps shadows open and crisp without muddy overlap
      const rScale = 0.68 + tVal * 0.42;
      const radiusPhys = clamp(radiusCss * rScale * dpr, 0.65, maxPhysRadius);

      const angle = r3 * Math.PI * 2;
      const dist = (0.14 + r2 * 0.58) * Math.max(cssW, cssH);
      const sxCss = clamp(txCss + Math.cos(angle) * dist, 3, cssW - 3);
      const syCss = clamp(tyCss + Math.sin(angle) * dist, 3, cssH - 3);

      // Gentle Bezier curve control point for organic cinematic convergence
      const perpAngle = angle + (r1 > 0.5 ? 1.15 : -1.15);
      const arcOffset = dist * 0.22 * (0.4 + r1 * 0.6);
      const cxCss = (sxCss + txCss) * 0.5 + Math.cos(perpAngle) * arcOffset;
      const cyCss = (syCss + tyCss) * 0.5 + Math.sin(perpAngle) * arcOffset;

      let appearMs;
      let departMs;
      let arriveMs;

      if (isFacialCore && !isDetailPass) {
        // Stage 3: Face & eyes assemble first so likeness emerges dramatically
        appearMs = r1 * 900;
        departMs = 950 + r2 * 1050;
        arriveMs = departMs + 2200 + r3 * 1300; // ~3.2s - 5.5s
      } else if (!isDetailPass) {
        // Stage 2 -> 4: Hair, hand, jewellery, saree base
        appearMs = 150 + r1 * 1250;
        departMs = 1350 + r2 * 1450;
        arriveMs = departMs + 2500 + r3 * 1650; // ~3.9s - 7.1s
      } else {
        // Stage 4: Additional fine-detail micro-particles complete the portrait
        appearMs = 500 + r1 * 1400;
        departMs = 2100 + r2 * 1600;
        arriveMs = Math.min(totalMs - 140, departMs + 2400 + r3 * 2250); // ~4.5s - 8.36s
      }

      particles.push({
        tx: txCss * dpr,
        ty: tyCss * dpr,
        sx: sxCss * dpr,
        sy: syCss * dpr,
        cx: cxCss * dpr,
        cy: cyCss * dpr,
        rPhys: radiusPhys,
        bucket: selectToneBucket(tVal, eVal, isFacialCore, r2),
        appearMs,
        departMs,
        arriveMs: Math.min(totalMs - 120, arriveMs)
      });
    }

    // Pass 1: Uniform jittered micro-grid for smooth tonal continuity across skin & fabric
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const r1 = seededHash(c, r);
        const r2 = seededHash(c + 43, r + 97);
        const r3 = seededHash(c * 3 + 11, r * 5 + 7);
        const nx = clamp((c + 0.5 + (r1 - 0.5) * 0.62) / cols, 0, 1);
        const ny = clamp((r + 0.5 + (r2 - 0.5) * 0.62) / rows, 0, 1);
        createParticle(nx, ny, baseRadiusCss, false, r1, r2, r3);
      }
    }

    // Pass 2: Edge-aware & facial-detail adaptive refinement (eyes, eyebrows, bindi, lips, nose, hand, jewellery)
    const detailCap = Math.max(4000, budget - particles.length);
    const detailCols = Math.round(cols * 1.32);
    const detailRows = Math.round(rows * 1.32);
    let detailAdded = 0;

    for (let r = 0; r < detailRows && detailAdded < detailCap; r++) {
      for (let c = 0; c < detailCols && detailAdded < detailCap; c++) {
        const r1 = seededHash(c + 313, r + 521);
        const r2 = seededHash(c * 2 + 19, r * 2 + 83);
        const r3 = seededHash(c + 701, r + 109);
        const nx = (c + 0.5 + (r1 - 0.5) * 0.72) / detailCols;
        const ny = (r + 0.5 + (r2 - 0.5) * 0.72) / detailRows;

        const maskVal = sampleBilinear(smoothMask, srcW, srcH, nx, ny);
        if (maskVal < 0.10) continue;

        const tVal = sampleBilinear(tone, srcW, srcH, nx, ny);
        if (tVal < 0.04) continue;

        const eVal = sampleBilinear(edgeMag, srcW, srcH, nx, ny);
        const eyeMouthDist = Math.hypot((nx - 0.475) / 0.145, (ny - 0.285) / 0.165);
        const handJewelDist = Math.hypot((nx - 0.48) / 0.20, (ny - 0.47) / 0.18);

        const inEyeMouth = eyeMouthDist <= 1.0;
        const inHandJewel = handJewelDist <= 1.0;

        const spawn =
          (inEyeMouth && (eVal > 0.11 || r3 > 0.48)) ||
          (inHandJewel && eVal > 0.17 && r3 > 0.45) ||
          (eVal > 0.26 && r3 > 0.52);

        if (spawn) {
          createParticle(nx, ny, detailRadiusCss, true, r1, r2, r3);
          detailAdded += 1;
        }
      }
    }

    portraitModel = {
      cssW,
      cssH,
      dpr,
      allParticles: particles,
      movingParticles: particles.slice(),
      spriteBank,
      startTime: preserveProgress ? portraitModel.startTime : performance.now()
    };

    if (prefersReducedMotion || state.portraitComplete) {
      settleAllParticlesImmediately();
    }
  }

  function stampSettledBatch(list) {
    if (!list.length) return;
    const buckets = Array.from({ length: TONE_BUCKETS }, () => []);
    for (let i = 0; i < list.length; i++) {
      buckets[list[i].bucket].push(list[i]);
    }
    settledCtx.setTransform(1, 0, 0, 1, 0, 0);
    for (let b = 0; b < TONE_BUCKETS; b++) {
      const group = buckets[b];
      if (!group.length) continue;
      settledCtx.fillStyle = PALETTE_RGBA[b];
      settledCtx.beginPath();
      for (let i = 0; i < group.length; i++) {
        const p = group[i];
        settledCtx.moveTo(p.tx + p.rPhys, p.ty);
        settledCtx.arc(p.tx, p.ty, p.rPhys, 0, Math.PI * 2);
      }
      settledCtx.fill();
    }
  }

  function settleAllParticlesImmediately() {
    settledCtx.setTransform(1, 0, 0, 1, 0, 0);
    settledCtx.clearRect(0, 0, settledCanvas.width, settledCanvas.height);
    stampSettledBatch(portraitModel.allParticles);
    portraitModel.movingParticles.length = 0;
  }

  function revealPrivateButton() {
    if (state.portraitComplete) return;
    state.portraitComplete = true;
    state.stage = 'ready';
    dom.privateBtn.disabled = false;
    dom.privateBtn.removeAttribute('aria-hidden');
    dom.privateBtn.classList.add('is-revealed');
  }

  function renderPortraitFrame(now) {
    if (state.stage !== 'opening' && state.stage !== 'ready') {
      state.portraitRafId = 0;
      return;
    }

    const ctx = dom.canvas.getContext('2d');
    const physW = dom.canvas.width;
    const physH = dom.canvas.height;
    const elapsed = now - portraitModel.startTime;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, physW, physH);

    if (prefersReducedMotion) {
      const fade = easeOutCubic(clamp(elapsed / 1200, 0, 1));
      ctx.globalAlpha = fade;
      ctx.drawImage(settledCanvas, 0, 0);
      ctx.globalAlpha = 1;
      if (fade >= 1) {
        revealPrivateButton();
        state.portraitRafId = 0;
        return;
      }
      state.portraitRafId = requestAnimationFrame(renderPortraitFrame);
      return;
    }

    const moving = portraitModel.movingParticles;
    const newlySettled = [];
    let writeIdx = 0;

    for (let i = 0; i < moving.length; i++) {
      const p = moving[i];
      if (elapsed >= p.arriveMs) {
        newlySettled.push(p);
      } else {
        moving[writeIdx++] = p;
      }
    }
    moving.length = writeIdx;

    if (newlySettled.length) {
      stampSettledBatch(newlySettled);
    }

    // Draw cached sharp settled particles
    ctx.globalAlpha = 1;
    ctx.drawImage(settledCanvas, 0, 0);

    // Draw traveling particles in Stages 1-4 using pre-rendered circular sprites
    if (moving.length > 0) {
      const { sprites, half } = portraitModel.spriteBank;
      for (let i = 0; i < moving.length; i++) {
        const p = moving[i];
        if (elapsed < p.appearMs) continue;

        let x;
        let y;
        let alpha;

        if (elapsed < p.departMs) {
          const appearT = clamp((elapsed - p.appearMs) / 650, 0, 1);
          const drift = (elapsed - p.appearMs) * 0.0011;
          x = p.sx + Math.sin(drift + p.bucket) * 2.2;
          y = p.sy + Math.cos(drift * 0.85 + p.bucket) * 2.2;
          alpha = appearT * 0.62;
        } else {
          const travelT = clamp((elapsed - p.departMs) / Math.max(1, p.arriveMs - p.departMs), 0, 1);
          const u = easeOutCubic(travelT);
          const inv = 1 - u;
          // Quadratic Bezier interpolation toward exact target coordinate
          x = inv * inv * p.sx + 2 * inv * u * p.cx + u * u * p.tx;
          y = inv * inv * p.sy + 2 * inv * u * p.cy + u * u * p.ty;
          alpha = 0.55 + 0.45 * u;
        }

        ctx.globalAlpha = alpha;
        ctx.drawImage(sprites[p.bucket], x - half, y - half);
      }
      ctx.globalAlpha = 1;
      state.portraitRafId = requestAnimationFrame(renderPortraitFrame);
      return;
    }

    // Stage 5 complete: every particle is settled and cached in settledCanvas.
    // Stop animation loop so final portrait remains 100% stable and efficient.
    revealPrivateButton();
    state.portraitRafId = 0;
  }

  /* =========================================================
     AUDIO PLAYBACK & TIMELINE SYNCHRONIZATION
     ========================================================= */
  function setupAudioListeners() {
    const audio = dom.audio;
    audio.addEventListener('error', () => {
      state.audioAvailable = false;
    });

    audio.addEventListener('ended', () => {
      state.audioEndedCount += 1;
      if (state.stage === 'letter' || state.stage === 'question') {
        audio.currentTime = 0;
        const p = audio.play();
        if (p && typeof p.catch === 'function') {
          p.catch(() => {});
        }
      }
    });
  }

  function startAudioPlayback() {
    state.audioStartPerf = performance.now();
    state.lastAudioTime = 0;

    if (!state.audioAvailable) return;

    try {
      dom.audio.currentTime = 0;
      dom.audio.muted = false;
      const playPromise = dom.audio.play();
      state.audioStarted = true;
      revealMuteControl();

      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          state.audioAvailable = false;
        });
      }
    } catch (_err) {
      state.audioAvailable = false;
    }
  }

  function revealMuteControl() {
    dom.muteBtn.hidden = false;
    requestAnimationFrame(() => {
      dom.muteBtn.classList.add('is-visible');
    });
  }

  function toggleMute() {
    const nextMuted = !dom.audio.muted;
    dom.audio.muted = nextMuted;
    dom.muteBtn.setAttribute('aria-pressed', String(nextMuted));
    dom.muteBtn.setAttribute('aria-label', nextMuted ? 'Unmute audio' : 'Mute audio');
  }

  function getTimelineSeconds() {
    const audio = dom.audio;
    if (
      state.audioAvailable &&
      state.audioStarted &&
      !audio.paused &&
      audio.readyState >= 2 &&
      state.audioEndedCount === 0
    ) {
      const current = audio.currentTime;
      if (current >= state.lastAudioTime) {
        state.lastAudioTime = current;
        return current;
      }
    }
    return (performance.now() - state.audioStartPerf) / 1000;
  }

  /* =========================================================
     SCENE 2: SECRET MESSAGE & HANDWRITTEN CORRECTION
     ========================================================= */
  function startSecretMessageSequence() {
    if (state.stage !== 'ready') return;
    state.stage = 'letter';

    startAudioPlayback();

    dom.privateBtn.disabled = true;
    dom.portraitScene.classList.add('is-receding');
    dom.ambientLight.classList.add('is-warm');
    dom.letterScene.classList.add('is-active');
    dom.letterScene.setAttribute('aria-hidden', 'false');

    const pathLen = dom.strikePath.getTotalLength ? dom.strikePath.getTotalLength() : 230;
    dom.strikePath.style.strokeDasharray = `${pathLen}`;
    dom.strikePath.style.strokeDashoffset = `${pathLen}`;

    const tl = CONFIG.audioTimeline;
    const sequenceEndAt = tl.correctionWriteAt + tl.correctionWriteDuration + tl.correctedHoldSeconds;
    let sentenceShown = false;
    let struckClassApplied = false;

    function tickLetterTimeline() {
      if (state.stage !== 'letter') return;

      const t = getTimelineSeconds();

      if (!sentenceShown && t >= tl.revealSentenceAt) {
        sentenceShown = true;
        dom.letterLine.classList.add('is-visible');
      }

      if (t >= tl.strikeThroughAt) {
        const rawStrike = clamp((t - tl.strikeThroughAt) / tl.strikeThroughDuration, 0, 1);
        const easedStrike = prefersReducedMotion ? (rawStrike > 0 ? 1 : 0) : easeOutCubic(rawStrike);
        dom.strikePath.style.strokeDashoffset = `${(pathLen * (1 - easedStrike)).toFixed(2)}`;

        if (!struckClassApplied && rawStrike >= 0.35) {
          struckClassApplied = true;
          dom.strikeTarget.classList.add('is-struck');
        }
      }

      if (t >= tl.correctionWriteAt) {
        const rawWrite = clamp((t - tl.correctionWriteAt) / tl.correctionWriteDuration, 0, 1);
        const easedWrite = prefersReducedMotion ? (rawWrite > 0 ? 1 : 0) : easeInOutCubic(rawWrite);
        dom.correctionText.style.opacity = prefersReducedMotion ? `${easeOutCubic(rawWrite)}` : '1';
        const rightClip = ((1 - easedWrite) * 100).toFixed(2);
        dom.correctionText.style.clipPath = `inset(0 ${rightClip}% 0 0)`;
        dom.correctionText.style.webkitClipPath = `inset(0 ${rightClip}% 0 0)`;
        dom.letterLine.setAttribute('aria-label', 'Tere liye mera pyaar amar');
      }

      if (t >= sequenceEndAt) {
        transitionToQuestionScene();
        return;
      }

      state.letterRafId = requestAnimationFrame(tickLetterTimeline);
    }

    state.letterRafId = requestAnimationFrame(tickLetterTimeline);
  }

  /* =========================================================
     SCENE 3 & 4: QUESTION & FINAL RESPONSE
     ========================================================= */
  function transitionToQuestionScene() {
    state.stage = 'question';
    if (state.letterRafId) {
      cancelAnimationFrame(state.letterRafId);
      state.letterRafId = 0;
    }

    dom.letterScene.classList.remove('is-active');
    dom.letterScene.setAttribute('aria-hidden', 'true');
    dom.portraitScene.classList.remove('is-active', 'is-receding');
    dom.portraitScene.classList.add('is-hidden');

    if (state.portraitRafId) {
      cancelAnimationFrame(state.portraitRafId);
      state.portraitRafId = 0;
    }

    window.setTimeout(() => {
      if (state.stage !== 'question') return;
      dom.questionScene.classList.add('is-active');
      dom.questionScene.setAttribute('aria-hidden', 'false');
    }, 1250);
  }

  function handleYesClick() {
    if (state.stage !== 'question') return;
    window.location.href = CONFIG.whatsappUrl;
  }

  function handleNoClick() {
    if (state.stage !== 'question') return;
    state.stage = 'closing';

    dom.btnYes.disabled = true;
    dom.btnNo.disabled = true;
    dom.audio.loop = false;

    dom.questionScene.classList.remove('is-active');
    dom.questionScene.setAttribute('aria-hidden', 'true');

    window.setTimeout(() => {
      dom.closingScene.classList.add('is-active');
      dom.closingScene.setAttribute('aria-hidden', 'false');
      typeClosingMessage();
    }, 1150);
  }

  function typeClosingMessage() {
    const fullText = CONFIG.closingText;
    dom.closingMessage.textContent = '';

    if (prefersReducedMotion) {
      dom.closingMessage.textContent = fullText;
      return;
    }

    const textNode = document.createTextNode('');
    const cursorEl = document.createElement('span');
    cursorEl.className = 'closing-cursor';
    cursorEl.setAttribute('aria-hidden', 'true');

    dom.closingMessage.appendChild(textNode);
    dom.closingMessage.appendChild(cursorEl);

    let index = 0;

    function typeNextChar() {
      if (index >= fullText.length) {
        window.setTimeout(() => {
          cursorEl.style.transition = 'opacity 1.2s ease';
          cursorEl.style.opacity = '0';
          window.setTimeout(() => {
            if (cursorEl.parentNode) cursorEl.remove();
          }, 1250);
        }, 1100);
        return;
      }

      const ch = fullText[index];
      textNode.nodeValue += ch;
      index += 1;

      let delay = 72 + Math.random() * 34;
      if (ch === ',') delay = 480;
      else if (ch === '\n') delay = 520;
      else if (ch === ' ') delay = 52;

      state.typingTimerId = window.setTimeout(typeNextChar, delay);
    }

    state.typingTimerId = window.setTimeout(typeNextChar, 380);
  }

  /* =========================================================
     IMAGE LOADING, DECODING & INITIALIZATION
     ========================================================= */
  function loadPortraitSource(sources, idx) {
    if (idx >= sources.length) {
      if (window.location.protocol === 'file:') {
        showLocalServerGuidance();
      } else {
        showPortraitError(
          'Unable to load the portrait photograph (<code>./Her.webp</code> / <code>./IMG_0621.webp</code>). ' +
          'Make sure the image file is in the same folder as <code>index.html</code>.'
        );
      }
      return;
    }

    const img = new Image();
    img.decoding = 'async';

    img.onload = () => {
      const decodePromise = typeof img.decode === 'function' ? img.decode() : Promise.resolve();
      decodePromise
        .catch(() => {})
        .then(() => {
          if (!img.naturalWidth || !img.naturalHeight) {
            loadPortraitSource(sources, idx + 1);
            return;
          }
          state.image = img;
          state.imageLoaded = true;
          buildPortraitModel(false);
          if (state.stage === 'opening' || state.stage === 'ready') {
            if (state.portraitComplete) {
              const ctx = dom.canvas.getContext('2d');
              ctx.setTransform(1, 0, 0, 1, 0, 0);
              ctx.drawImage(settledCanvas, 0, 0);
            } else {
              state.portraitRafId = requestAnimationFrame(renderPortraitFrame);
            }
          }
        });
    };

    img.onerror = () => {
      loadPortraitSource(sources, idx + 1);
    };

    img.src = sources[idx];
  }

  function handleResize() {
    if (state.stage !== 'opening' && state.stage !== 'ready') return;
    window.clearTimeout(state.resizeTimerId);
    state.resizeTimerId = window.setTimeout(() => {
      buildPortraitModel(true);
      if (state.portraitComplete && state.stage === 'ready') {
        const ctx = dom.canvas.getContext('2d');
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, dom.canvas.width, dom.canvas.height);
        ctx.drawImage(settledCanvas, 0, 0);
      }
    }, 140);
  }

  function init() {
    setupAudioListeners();

    dom.privateBtn.addEventListener('click', startSecretMessageSequence);
    dom.muteBtn.addEventListener('click', toggleMute);
    dom.btnYes.addEventListener('click', handleYesClick);
    dom.btnNo.addEventListener('click', handleNoClick);
    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleResize);

    loadPortraitSource(CONFIG.portraitSources, 0);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
