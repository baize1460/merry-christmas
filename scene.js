/* Stage 2 — a projected 3D point scene. UI lives independently in app.js. */
(() => {
  'use strict';
  const canvas = document.querySelector('#sky');
  const ctx = canvas.getContext('2d', { alpha: false });
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const TAU = Math.PI * 2;
  let width, height, pixelRatio, layout, particles, background, dust, driftingParticles;
  let lastFrame = 0, clock = 0, previous = 0, seed = 1225;
  let rotationClock = 0;
  const sceneSettings = { quality: 'auto', brightness: 65, rotation: 25, meteors: true };
  let resolutionScale = 1, slowWindows = 0, measuredWindows = 0;
  const photoThumbnails = new WeakMap();
  function photoThumbnail(image) {
    if (photoThumbnails.has(image)) return photoThumbnails.get(image);
    const thumbnail = document.createElement('canvas');
    thumbnail.width = thumbnail.height = 256;
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    thumbnail.getContext('2d').drawImage(image, (image.naturalWidth - side) / 2,
      (image.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
    photoThumbnails.set(image, thumbnail);
    return thumbnail;
  }
  const frameMetrics = { start: 0, frames: 0, total: 0, worst: 0, transition: false };
  const transitionMetrics = { frames: 0, total: 0, worst: 0 };
  let pointer = { x: 0, y: 0 }, drift = { x: 0, y: 0 };
  const handField = { x: 0, y: 0, strength: 0, target: 0, response: .14 };
  const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const palette = ['#ece5ff', '#ffedf8', '#e6ddff', '#f2c2de'];
  const transition = { active: false, from: 0, to: 0, start: 0, duration: 3.8, progress: 0 };
  let scatter = 0;
  const clamp = value => Math.max(0, Math.min(1, value));
  const smooth = value => { const x = clamp(value); return x * x * (3 - 2 * x); };
  const lerp = (a, b, x) => a + (b - a) * x;
  const scatterButton = document.querySelector('#scatter');
  const gatherButton = document.querySelector('#gather');
  const status = document.querySelector('#scene-status');
  const nearestButton = document.querySelector('#nearest-photo');
  let selectedPhoto = -1, hoveredPhoto = -1;
  function beginTransition(target) {
    if (transition.active || target === scatter) return;
    if (viewer.open) resetPhotoViewer();
    transition.from = scatter; transition.to = target;
    transition.start = clock; transition.duration = target ? 4.6 : 5.0;
    transition.progress = 0; transition.active = true;
    transitionMetrics.frames = 0; transitionMetrics.total = 0; transitionMetrics.worst = 0;
    scatterButton.disabled = gatherButton.disabled = true;
    nearestButton.disabled = true;
    status.textContent = target ? '星光正在散开…' : '星光正在归来…';
  }
  scatterButton.addEventListener('click', () => beginTransition(1));
  gatherButton.addEventListener('click', () => beginTransition(0));

  // Pre-render luminous points, rather than allocating thousands of gradients per frame.
  function sprite(color) {
    const image = document.createElement('canvas');
    image.width = image.height = 64;
    const c = image.getContext('2d');
    const gradient = c.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, '#ffffff');
    gradient.addColorStop(.07, color);
    gradient.addColorStop(.18, color + 'aa');
    gradient.addColorStop(.4, color + '25');
    gradient.addColorStop(1, color + '00');
    c.fillStyle = gradient;
    c.fillRect(0, 0, 64, 64);
    return image;
  }
  const lights = palette.map(sprite);
  // Draw the main point cloud in one GPU batch; retain Canvas for lettering and ornaments.
  // Canvas remains the fallback on machines without WebGL.
  function createPointRenderer() {
    const surface = document.createElement('canvas');
    const gl = surface.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: false });
    if (!gl) return null;
    function shader(type, source) {
      const result = gl.createShader(type); gl.shaderSource(result, source); gl.compileShader(result);
      if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) throw new Error('Particle shader compilation failed');
      return result;
    }
    try {
      const program = gl.createProgram();
      gl.attachShader(program, shader(gl.VERTEX_SHADER, `
        attribute vec2 position; attribute float size; attribute float opacity; attribute float tint;
        uniform vec2 resolution; uniform float density;
        varying float alpha; varying float colorIndex;
        void main(){ gl_Position=vec4(position.x/resolution.x*2.0-1.0,1.0-position.y/resolution.y*2.0,0.0,1.0);
          gl_PointSize=size*8.0*density; alpha=opacity; colorIndex=tint; }
      `));
      gl.attachShader(program, shader(gl.FRAGMENT_SHADER, `
        precision mediump float;
        uniform sampler2D sprite0; uniform sampler2D sprite1; uniform sampler2D sprite2; uniform sampler2D sprite3;
        varying float alpha; varying float colorIndex;
        void main(){ vec4 light;
          if(colorIndex<0.5) light=texture2D(sprite0,gl_PointCoord);
          else if(colorIndex<1.5) light=texture2D(sprite1,gl_PointCoord);
          else if(colorIndex<2.5) light=texture2D(sprite2,gl_PointCoord);
          else light=texture2D(sprite3,gl_PointCoord);
          gl_FragColor=vec4(light.rgb*light.a*alpha,light.a*alpha); }
      `));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Particle shader link failed');
      gl.useProgram(program);
      const buffer = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      const data = new Float32Array(70000 * 5);
      gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
      for (const [name, length, offset] of [['position', 2, 0], ['size', 1, 2], ['opacity', 1, 3], ['tint', 1, 4]]) {
        const location = gl.getAttribLocation(program, name); gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, length, gl.FLOAT, false, 20, offset * 4);
      }
      lights.forEach((image, index) => {
        gl.activeTexture(gl.TEXTURE0 + index);
        gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.uniform1i(gl.getUniformLocation(program, 'sprite' + index), index);
      });
      const resolution = gl.getUniformLocation(program, 'resolution');
      const density = gl.getUniformLocation(program, 'density');
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      let count = 0, lost = false;
      surface.addEventListener('webglcontextlost', event => { event.preventDefault(); lost = true; });
      return {
        get available() { return !lost; },
        resize() {
          surface.width = canvas.width; surface.height = canvas.height;
          gl.viewport(0, 0, surface.width, surface.height);
          gl.uniform2f(resolution, width, height); gl.uniform1f(density, pixelRatio);
        },
        begin() { count = 0; },
        add(x, y, size, alpha, color) {
          if (count + 5 > data.length) return;
          data[count++] = x; data[count++] = y; data[count++] = size;
          data[count++] = clamp(alpha); data[count++] = color;
        },
        flush() {
          gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, count));
          gl.drawArrays(gl.POINTS, 0, count / 5);
          ctx.globalAlpha = 1; ctx.drawImage(surface, 0, 0, width, height);
        }
      };
    } catch { return null; }
  }
  const pointRenderer = createPointRenderer();
  let batching = false;
  const halo = sprite('#d3a4ed');
  // Cache a soft, tapered diffraction ray once; breathing only transforms it.
  const starRay = document.createElement('canvas');
  starRay.width = 1024; starRay.height = 64;
  const rayContext = starRay.getContext('2d');
  const rayPixels = rayContext.createImageData(1024, 64);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 1024; x++) {
    const distance = Math.abs(x - 511.5) / 512;
    const spread = .55 + 4 * Math.pow(1 - distance, 3);
    const alpha = Math.exp(-Math.pow((y - 31.5) / spread, 2)) * Math.pow(1 - distance, 2.4);
    const i = (y * 1024 + x) * 4;
    rayPixels.data[i] = 255; rayPixels.data[i + 1] = 244;
    rayPixels.data[i + 2] = 238; rayPixels.data[i + 3] = Math.round(alpha * 255);
  }
  rayContext.putImageData(rayPixels, 0, 0);
  function starBreath(t) {
    return Math.pow(.5 - .5 * Math.cos(TAU * t / 6.8 + .8), 1.35);
  }
  // Faint auroral curtains, baked at low resolution so motion needs only three blits.
  const auroraCurtains = Array.from({ length: 3 }, (_, layer) => {
    const texture = document.createElement('canvas');
    texture.width = 512; texture.height = 256;
    const context = texture.getContext('2d');
    const pixels = context.createImageData(512, 256);
    const color = [[94, 190, 167], [139, 128, 211], [88, 149, 194]][layer];
    for (let x = 0; x < 512; x++) {
      const u = x / 511;
      const edge = .48 + .26 * Math.sin(u * 7.8 + layer * 1.7)
        + .075 * Math.sin(u * 15.5 + layer * .8);
      const focus = .5 + .5 * Math.sin(u * 10.5 + layer * 2.4);
      const thickness = .035 + .085 * (1 - focus);
      const patch = .22 + .78 * Math.pow(.5 + .5 * Math.sin(u * 13 + layer * 2), 1.2);
      for (let y = 0; y < 256; y++) {
        const distance = y / 255 - edge;
        // Irregular folds dissolve into broad mist. Varying width and broken light
        // remove the evenly spaced, wire-like ridges of the previous version.
        const veil = Math.exp(-Math.pow(distance / thickness, 2));
        const underpaint = Math.exp(-Math.pow((distance + .06) / .22, 2));
        const fold = Math.exp(-Math.pow((distance + .12 + .04 * Math.sin(u * 18)) / .08, 2));
        const grain = .97 + .03 * Math.sin(x * 12.9898 + y * 78.233 + layer * 31);
        const alpha = (veil * patch * .65 + underpaint * .27 + fold * patch * .13)
          * grain * Math.pow(Math.sin(u * Math.PI), 1.1);
        const gold = layer === 0 ? veil * patch * .25 : 0;
        const i = (y * 512 + x) * 4;
        pixels.data[i] = color[0] + gold * 130; pixels.data[i + 1] = color[1] + gold * 35;
        pixels.data[i + 2] = color[2] - gold * 65; pixels.data[i + 3] = Math.round(alpha * 225);
      }
    }
    context.putImageData(pixels, 0, 0);
    return texture;
  });
  const auroraFlow = auroraCurtains.map(() => {
    const surface = document.createElement('canvas');
    surface.width = 512; surface.height = 288;
    return { surface, context: surface.getContext('2d'), frame: -1 };
  });
  function flowingAurora(layer, t) {
    const flow = auroraFlow[layer];
    const frame = Math.floor(t * 24);
    if (flow.frame === frame) return flow.surface;
    flow.frame = frame;
    const c = flow.context;
    c.clearRect(0, 0, 512, 288);
    // Deform a small cached texture: waves and travelling brightness follow the
    // existing folds, without a full-screen blur or extra particle simulation.
    for (let x = 0; x < 512; x += 4) {
      const u = x / 512;
      const wave = Math.sin(u * 9 - t * .42 + layer * 1.6) * 11
        + Math.sin(u * 17 + t * .25 + layer) * 4;
      const light = .5 + .5 * Math.sin(u * 11 - t * .58 + layer * 2);
      c.globalAlpha = .5 + .5 * light * light;
      c.drawImage(auroraCurtains[layer], x, 0, 4, 256, x, 16 + wave, 4, 256);
    }
    return flow.surface;
  }
  function drawAurora(t) {
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    for (let layer = 0; layer < auroraCurtains.length; layer++) {
      const phase = t * .065 + layer * 2.1;
      const breathing = .5 - .5 * Math.cos(t * Math.PI * 2 / 9 + layer * 1.4);
      ctx.globalAlpha = .17 + .16 * breathing;
      ctx.save();
      ctx.translate(width * (.48 + Math.sin(phase) * .04), height * (.06 + layer * .12));
      ctx.rotate(-.12 + layer * .09 + Math.sin(phase * .6) * .025);
      ctx.transform(1, Math.sin(phase + layer) * .025, Math.sin(phase * .7) * .06, 1, 0, 0);
      ctx.drawImage(flowingAurora(layer, t), -width * .6, -height * .08,
        width * 1.2, height * (.58 + .035 * Math.sin(phase + 1)));
      ctx.restore();
    }
    ctx.restore();
  }
  // A cached scattering field: soft cone edges and several brighter shafts in thin mist.
  // Rendering this once avoids a full-resolution blur on every animation frame.
  const volume = document.createElement('canvas');
  volume.width = 320; volume.height = 512;
  const volumeContext = volume.getContext('2d');
  const volumePixels = volumeContext.createImageData(volume.width, volume.height);
  for (let row = 0; row < volume.height; row++) {
    const v = row / (volume.height - 1);
    const spread = .018 + v * .96;
    const fade = Math.min(1, v / .025) * Math.pow(1 - v, 1.1);
    for (let col = 0; col < volume.width; col++) {
      const u = (col / (volume.width - 1) - .5) * 2;
      const q = u / spread;
      const cone = Math.exp(-q * q * 2.3);
      let shafts = 0;
      for (const axis of [-.75, -.43, -.12, .23, .57, .8]) {
        const distance = (q - axis) / .18;
        shafts += Math.exp(-distance * distance * .5) * .032;
      }
      const density = (.105 + shafts) * cone * fade;
      const i = (row * volume.width + col) * 4;
      volumePixels.data[i] = 220;
      volumePixels.data[i + 1] = 211;
      volumePixels.data[i + 2] = 249;
      volumePixels.data[i + 3] = Math.round(density * 255);
    }
  }
  volumeContext.putImageData(volumePixels, 0, 0);
  const photos = ['winter', 'forest', 'christmas', 'snow', 'lights', 'mountain', 'lake', 'night', 'landscape', 'travel'].map(name => {
    const image = new Image(); image.src = `${name}.jpg`; return image;
  });
  // Deliberately irregular 3D anchors, independent of tree height and spiral angle.
  const photoAnchors = [
    [-.88, -.57, .22], [-.32, -.82, -.42], [.31, -.64, .48], [.91, -.29, -.22],
    [-.63, -.08, .57], [.13, -.13, -.67], [.66, .26, .42], [-.91, .44, -.27],
    [-.23, .67, .35], [.35, .77, -.38]
  ];
  const photoCopy = [
    ['冬日来信', '把这一刻，留给温柔的冬天。'],
    ['静谧之间', '走得慢一点，也许会遇见新的风景。'],
    ['圣诞微光', '愿每一份期待，都有星光回应。'],
    ['雪的诗篇', '在安静的时光里，收藏一份纯粹。'],
    ['灯火可亲', '总有一束光，为你亮起。'],
    ['远方的风', '把向往，写进下一段旅程。'],
    ['山水之间', '让心事暂歇，让美好停留。'],
    ['仰望此刻', '愿你眼里有光，心中有远方。'],
    ['遇见绿意', '平凡的一天，也值得被珍藏。'],
    ['一路拾光', '所遇皆温柔，所行皆欢喜。']
  ];
  const viewer = document.querySelector('#photo-viewer');
  const card = viewer.querySelector('.photo-card');
  const largePhoto = document.querySelector('#large-photo');
  const targetLayer = document.querySelector('#photo-targets');
  let cardAnimation = null, closingPhoto = false;
  const photoButtons = photos.map((image, index) => {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'photo-hit';
    button.setAttribute('aria-label', `查看照片：${photoCopy[index][0]}`);
    button.title = `${photoCopy[index][0]} · 点击放大`;
    button.innerHTML = `<span>${photoCopy[index][0]}</span>`;
    button.addEventListener('pointerenter', () => { hoveredPhoto = index; });
    button.addEventListener('pointerleave', () => { if (hoveredPhoto === index) hoveredPhoto = -1; });
    button.addEventListener('focus', () => { hoveredPhoto = index; });
    button.addEventListener('blur', () => { if (hoveredPhoto === index) hoveredPhoto = -1; });
    button.addEventListener('click', () => openPhoto(index));
    targetLayer.append(button); return button;
  });
  function fillPhoto(index) {
    selectedPhoto = index;
    largePhoto.src = photos[index].src;
    largePhoto.alt = photoCopy[index][0];
    document.querySelector('#photo-title').textContent = photoCopy[index][0];
    document.querySelector('#photo-description').textContent = photoCopy[index][1];
    document.querySelector('#photo-counter').textContent = `${index + 1} / ${photos.length}`;
    viewer.dataset.photoIndex = index;
  }
  function flightTransform(rect, target) {
    return `translate(${rect.x + rect.width / 2 - target.x - target.width / 2}px,${rect.y + rect.height / 2 - target.y - target.height / 2}px) scale(${Math.max(.02, rect.width / target.width)},${Math.max(.02, rect.height / target.height)}) rotate(-7deg)`;
  }
  function openPhoto(index) {
    if (transition.active || closingPhoto || index < 0 || index >= photos.length) return;
    const origin = photoButtons[index].getBoundingClientRect();
    cardAnimation?.cancel(); fillPhoto(index);
    if (!viewer.open) viewer.showModal();
    cardAnimation = card.animate([
      { transform: flightTransform(origin, card.getBoundingClientRect()), opacity: .25 },
      { transform: 'translate(0,0) scale(1) rotate(-1deg)', opacity: 1 }
    ], { duration: motion.matches ? 0 : 650, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'none' });
    hoveredPhoto = -1;
  }
  function resetPhotoViewer() {
    cardAnimation?.cancel(); cardAnimation = null;
    viewer.close(); selectedPhoto = -1; closingPhoto = false;
  }
  async function closePhoto() {
    if (!viewer.open || closingPhoto) return;
    closingPhoto = true; cardAnimation?.cancel();
    const index = selectedPhoto;
    const destination = photoButtons[index].getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    cardAnimation = card.animate([
      { transform: 'translate(0,0) scale(1) rotate(0deg)', opacity: 1 },
      { transform: flightTransform(destination, rect), opacity: .05 }
    ], { duration: motion.matches ? 0 : 460, easing: 'cubic-bezier(.55,0,.8,.45)', fill: 'forwards' });
    try { await cardAnimation.finished; } catch { return; }
    resetPhotoViewer();
    if (!transition.active) {
      photoButtons[index].disabled = false;
      photoButtons[index].style.visibility = 'visible';
      photoButtons[index].focus({ preventScroll: true });
    }
  }
  function browsePhoto(step) {
    if (closingPhoto || selectedPhoto < 0) return;
    cardAnimation?.cancel();
    fillPhoto((selectedPhoto + step + photos.length) % photos.length);
    cardAnimation = card.animate([
      { opacity: .4, transform: `translateX(${step * 16}px) rotate(${step * 2}deg)` },
      { opacity: 1, transform: 'translateX(0) rotate(0deg)' }
    ], { duration: motion.matches ? 0 : 380, easing: 'ease-out' });
  }
  function nearestPhotoIndex() {
    let nearest = -1, depth = -Infinity;
    photos.forEach((_, index) => {
      const pos = photoPosition(index, rotationClock, scatter);
      if (pos.z > depth && pos.x > 0 && pos.x < width && pos.y > 0 && pos.y < height) { depth = pos.z; nearest = index; }
    });
    return nearest;
  }
  nearestButton.addEventListener('click', () => {
    if (transition.active) return;
    const nearest = nearestPhotoIndex();
    if (nearest >= 0) openPhoto(nearest);
  });
  viewer.querySelector('.photo-close').addEventListener('click', closePhoto);
  viewer.addEventListener('cancel', event => { event.preventDefault(); closePhoto(); });
  viewer.addEventListener('click', event => { if (event.target === viewer) closePhoto(); });
  viewer.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft') { event.preventDefault(); browsePhoto(-1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); browsePhoto(1); }
  });
  document.querySelector('#previous-photo').addEventListener('click', () => browsePhoto(-1));
  document.querySelector('#next-photo').addEventListener('click', () => browsePhoto(1));

  // Coloured decorations are made of tiny points, keeping their red and gold pigments.
  function ornament(kind, variant = 0) {
    const mask = document.createElement('canvas'); mask.width = mask.height = 100;
    const c = mask.getContext('2d');
    c.fillStyle = variant ? '#b62e62' : '#e72b50';
    if (kind === 'gift') {
      c.fillRect(22, 38, 57, 47); c.fillRect(18, 32, 65, 11);
      c.fillStyle = '#ffcf73'; c.fillRect(45, 32, 9, 53); c.fillRect(22, 58, 57, 7);
      c.strokeStyle = '#ffcf73'; c.lineWidth = 5;
      c.beginPath(); c.ellipse(36, 24, 15, 7, .5, 0, TAU); c.ellipse(63, 24, 15, 7, -.5, 0, TAU); c.stroke();
    } else if (kind === 'bauble') {
      const g = c.createRadialGradient(38, 41, 2, 52, 54, 32);
      g.addColorStop(0, '#fff0bb'); g.addColorStop(.22, variant ? '#c4dce8' : '#f3bb68');
      g.addColorStop(1, variant ? '#486d98' : '#b4404c');
      c.fillStyle = g; c.beginPath(); c.arc(50, 55, 29, 0, TAU); c.fill();
      c.fillStyle = '#efc477'; c.fillRect(43, 20, 14, 9);
      c.strokeStyle = '#ffe5c3'; c.lineWidth = 2;
      c.beginPath(); c.arc(50, 18, 6, Math.PI, TAU); c.stroke();
      c.beginPath(); c.ellipse(50, 55, 28, 9, -.3, 0, TAU); c.stroke();
    } else if (kind === 'cane') {
      c.strokeStyle = '#f7e8dd'; c.lineWidth = 15; c.lineCap = 'round';
      const hook = () => { c.beginPath(); c.moveTo(40, 84); c.lineTo(40, 35); c.bezierCurveTo(40, 10, 73, 10, 73, 34); c.stroke(); };
      hook(); c.strokeStyle = '#d82f57'; c.lineWidth = 6;
      for (let y = 38; y < 80; y += 15) { c.beginPath(); c.moveTo(34, y + 5); c.lineTo(46, y - 2); c.stroke(); }
      c.beginPath(); c.moveTo(48, 19); c.lineTo(55, 27); c.moveTo(64, 18); c.lineTo(65, 29); c.stroke();
    } else if (kind === 'snowflake') {
      c.translate(50, 50); c.strokeStyle = '#c9dfef'; c.lineWidth = 3;
      for (let arm = 0; arm < 6; arm++) {
        c.rotate(TAU / 6); c.beginPath(); c.moveTo(0, 0); c.lineTo(0, -33);
        c.moveTo(-9, -23); c.lineTo(0, -15); c.lineTo(9, -23);
        c.moveTo(-6, -32); c.lineTo(0, -25); c.lineTo(6, -32); c.stroke();
      }
      c.setTransform(1, 0, 0, 1, 0, 0);
    } else {
      c.fillStyle = '#ffd167'; c.beginPath(); c.moveTo(21, 73);
      c.bezierCurveTo(35, 60, 25, 33, 46, 29); c.lineTo(46, 24); c.lineTo(55, 24); c.lineTo(55, 29);
      c.bezierCurveTo(76, 33, 65, 60, 80, 73); c.closePath(); c.fill();
      c.fillRect(18, 74, 65, 5); c.beginPath(); c.arc(50, 82, 6, 0, TAU); c.fill();
      c.fillStyle = '#ee3455'; c.beginPath(); c.moveTo(50, 26); c.lineTo(29, 10); c.lineTo(26, 31); c.lineTo(50, 22); c.lineTo(74, 10); c.lineTo(77, 31); c.fill();
    }
    const data = c.getImageData(0, 0, 100, 100).data;
    c.clearRect(0, 0, 100, 100);
    for (let y = 0; y < 100; y += 2) for (let x = 0; x < 100; x += 2) {
      const i = (y * 100 + x) * 4;
      if (data[i + 3] < 100) continue;
      c.fillStyle = `rgb(${data[i]},${data[i + 1]},${data[i + 2]})`;
      c.shadowColor = c.fillStyle; c.shadowBlur = 2;
      c.globalAlpha = .65 + random() * .35;
      c.beginPath(); c.arc(x + random() * .8, y + random() * .8, .55 + random() * .38, 0, TAU); c.fill();
    }
    return mask;
  }
  const decorations = ['gift', 'bell', 'bauble', 'cane', 'snowflake', 'gift', 'bauble']
    .map((kind, index) => ornament(kind, index >= 5 ? 1 : 0));
  const ornamentDust = [sprite('#e95479'), sprite('#ffd28a'), sprite('#b8d6f6')];
  function softGlow(x, y, rx, ry, strength, color = '209,180,244') {
    ctx.save(); ctx.translate(x, y); ctx.scale(rx, ry);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, `rgba(255,242,255,${strength})`);
    g.addColorStop(.18, `rgba(${color},${strength * .65})`);
    g.addColorStop(.5, `rgba(${color},${strength * .22})`);
    g.addColorStop(1, `rgba(${color},0)`);
    ctx.globalAlpha = 1; ctx.fillStyle = g; ctx.fillRect(-1, -1, 2, 2); ctx.restore();
  }

  function treeRadius(y) {
    // Repeated skirts suggest branches, while keeping a continuous particle silhouette.
    const tier = (y * 8.4) % 1;
    return Math.pow(y, .91) * (.84 + .16 * Math.pow(tier, 1.5));
  }
  // Bound the two composited rendering surfaces on high-DPI and large monitors.
  // Text and controls remain native-resolution DOM; scene geometry stays in CSS pixels.
  function resizeSurfaces() {
    const quality = sceneSettings.quality;
    const budget = quality === 'fine' ? 4500000 : quality === 'smooth' ? 1300000 : 2400000;
    const cap = quality === 'fine' ? 2 : quality === 'smooth' ? 1 : 1.5;
    pixelRatio = Math.min(devicePixelRatio || 1, cap,
      Math.sqrt(budget / Math.max(1, width * height))) * (quality === 'auto' ? resolutionScale : 1);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    pointRenderer?.resize();
  }
  function resize() {
    width = innerWidth; height = innerHeight;
    resizeSurfaces();
    const mobile = width < 700;
    const compact = width < 420;
    layout = {
      x: width * .57, top: height * (compact ? .13 : mobile ? .16 : .13),
      h: height * (compact ? .43 : mobile ? .49 : .66),
      r: Math.min(width * (mobile ? .29 : .19), height * (compact ? .43 : mobile ? .49 : .66) * .43)
    };
    seed = 1225;
    const qualityScale = { auto: 1, smooth: .65, fine: 1.2 }[sceneSettings.quality];
    const count = Math.round((mobile ? 12000 : 20500) * qualityScale);
    particles = Array.from({ length: count }, () => {
      const y = Math.pow(random(), .69), angle = random() * TAU;
      const shell = random() < .72;
      return {
        y, angle, radius: treeRadius(y) * (shell ? .83 + random() * .17 : Math.sqrt(random()) * .8),
        size: .38 + Math.pow(random(), 3) * 1.35,
        phase: random() * TAU, color: random() < .09 ? 3 : Math.floor(random() * 3),
        glint: random() < .006,
        // A dense central body, with only a sparse outer halo crossing screen edges.
        cloudRadius: random() < .92 ? .16 + Math.pow(random(), 1.65) * 1.65 : 2 + random() * 1.1,
        cloudY: (random() - .5) * (random() < .88 ? .8 : 1.5),
        trail: random() < .03, offsetX: 0, offsetY: 0
      };
    });
    background = Array.from({ length: mobile ? 130 : 260 }, () => ({
      x: random(), y: random(), size: .2 + random() * .7, phase: random() * TAU
    }));
    driftingParticles = Array.from({ length: mobile ? 620 : 1150 }, () => ({
      y: random(), angle: random() * TAU, radius: 1.12 + random() * 1.05,
      phase: random() * TAU, speed: .035 + random() * .065, size: .3 + random() * .9, offsetX: 0, offsetY: 0
    }));
    dust = Array.from({ length: mobile ? 400 : 850 }, () => ({
      x: (random() - .5) * 4.6, y: random() * 1.45,
      z: random(), phase: random() * TAU, size: .3 + random() * 1.05, offsetX: 0, offsetY: 0
    }));
  }
  function point(x, y, size, alpha, color = 0) {
    alpha *= sceneSettings.brightness / 65;
    const margin = size * 4;
    if (alpha <= .002 || x < -margin || y < -margin || x > width + margin || y > height + margin) return;
    if (batching) { pointRenderer.add(x, y, size, alpha, color); return; }
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.drawImage(lights[color], x - size * 4, y - size * 4, size * 8, size * 8);
  }
  function glow(x, y, rx, ry, alpha) {
    ctx.globalAlpha = alpha;
    ctx.drawImage(halo, x - rx, y - ry, rx * 2, ry * 2);
  }
  function project(y, angle, radius) {
    const z = Math.sin(angle) * radius;
    const perspective = 1 / (1 - z * .15);
    return {
      x: layout.x + Math.cos(angle) * radius * layout.r * perspective + drift.x * (1 + z),
      y: layout.top + y * layout.h + z * layout.r * .16 + drift.y * z,
      z, scale: perspective
    };
  }
  function particleBlend(y, progress = transition.progress) {
    if (!transition.active) return scatter;
    // Release runs down the branches; return builds the tree upward from its base.
    const delay = (transition.to ? y : 1 - y) * .22;
    const local = smooth((progress - delay) / .78);
    return lerp(transition.from, transition.to, local);
  }
  function morphPoint(y, angle, radius, cloudRadius, cloudY, amount, phase = 0, cloudAngle = angle + cloudRadius * 1.8) {
    const origin = project(y, angle, radius);
    if (amount <= 0) return origin;
    // A broad, slowly rotating spiral with a deep halo, rather than a flat particle plane.
    const a = cloudAngle;
    const z = Math.sin(a) * cloudRadius;
    const perspective = 1 / Math.max(.55, 1 - z * .16);
    const spread = Math.min(layout.r * 1.18, width * .25);
    const destination = {
      x: layout.x + Math.cos(a) * cloudRadius * spread * perspective + drift.x,
      y: layout.top + layout.h * .49 + (cloudY * layout.h * .82 + z * spread * .25) * perspective,
      z, scale: perspective
    };
    // Curving paths add a fleeting orbital sweep, vanishing at both endpoints.
    const arc = Math.sin(amount * Math.PI);
    const direction = transition.to ? 1 : -1;
    return {
      x: lerp(origin.x, destination.x, amount) + Math.sin(angle + phase) * layout.r * .95 * arc * direction,
      y: lerp(origin.y, destination.y, amount) - Math.cos(angle + phase) * layout.h * .3 * arc,
      z: lerp(origin.z, z, amount), scale: lerp(origin.scale, destination.scale, amount)
    };
  }
  function drawParticleTrail(p, rotation, amount, head) {
    // Sample the actual earlier curved trajectory, instead of a straight head-tail chord.
    // Overlapping soft sprites avoid hard, needle-like strokes and taper into transparency.
    let history = .024;
    const previousPoint = morphPoint(p.y, p.angle + rotation - history * transition.duration * .045 * sceneSettings.rotation / 25,
      p.radius, p.cloudRadius, p.cloudY, particleBlend(p.y, Math.max(0, transition.progress - history)), p.phase);
    const distance = Math.hypot(head.x - previousPoint.x, head.y - previousPoint.y);
    history *= Math.min(1, 25 / Math.max(1, distance));
    const strength = Math.sin(amount * Math.PI) * .2;
    for (let sample = 12; sample > 0; sample--) {
      const age = history * sample / 12;
      const earlier = particleBlend(p.y, Math.max(0, transition.progress - age));
      const pos = morphPoint(p.y, p.angle + rotation - age * transition.duration * .045 * sceneSettings.rotation / 25,
        p.radius, p.cloudRadius, p.cloudY, earlier, p.phase);
      const fade = 1 - sample / 13;
      point(pos.x, pos.y, (.7 + fade * .65) * Math.min(1.4, pos.scale), strength * fade * fade, p.color);
    }
  }
  function handRepulsion(pos, particle) {
    const radius = Math.max(50, Math.min(88, width * .135));
    const dx = pos.x - handField.x, dy = pos.y - handField.y;
    const distanceSquared = dx * dx + dy * dy;
    let targetX = 0, targetY = 0;
    if (handField.strength > .002 && distanceSquared < radius * radius) {
      const distance = Math.sqrt(distanceSquared);
      const edge = 1 - distance / radius;
      const force = edge * edge * 34 * handField.strength;
      const nx = distance > .01 ? dx / distance : Math.cos(particle.phase);
      const ny = distance > .01 ? dy / distance : Math.sin(particle.phase);
      targetX = nx * force; targetY = ny * force;
    }
    particle.offsetX += (targetX - particle.offsetX) * handField.response;
    particle.offsetY += (targetY - particle.offsetY) * handField.response;
    pos.x += particle.offsetX; pos.y += particle.offsetY;
    return pos;
  }
  function star(x, y, radius, alpha) {
    ctx.globalAlpha = alpha;
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, '#fffaff');
    gradient.addColorStop(.13, '#e8d5f9c0');
    gradient.addColorStop(1, '#d6b0fa00');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.moveTo(x, y - radius);
    ctx.quadraticCurveTo(x + 1.5, y - 1.5, x + radius * .7, y);
    ctx.quadraticCurveTo(x + 1.5, y + 1.5, x, y + radius);
    ctx.quadraticCurveTo(x - 1.5, y + 1.5, x - radius * .7, y);
    ctx.quadraticCurveTo(x - 1.5, y - 1.5, x, y - radius);
    ctx.fill();
  }
  function drawMeteor(t, offset, startX, startY) {
    if (!sceneSettings.meteors) return;
    const cycle = (t + offset) % 15;
    if (cycle > 1.5 || motion.matches) return;
    const progress = cycle / 1.5;
    // Head velocity and tail share the exact same unit vector at every viewport ratio.
    const ux = .907, uy = .421;
    const distance = Math.min(width * .48, 650);
    const x = width * startX + progress * distance * ux;
    const y = height * startY + progress * distance * uy;
    const length = Math.min(width * .19, 220);
    const fade = Math.sin(progress * Math.PI);
    ctx.globalAlpha = fade;
    const gradient = ctx.createLinearGradient(x - length * ux, y - length * uy, x, y);
    gradient.addColorStop(0, '#d0b9f900');
    gradient.addColorStop(.85, '#e9deff70');
    gradient.addColorStop(1, '#ffffff');
    ctx.strokeStyle = gradient; ctx.lineWidth = 1.6;
    ctx.shadowColor = '#d4bfff'; ctx.shadowBlur = 7;
    ctx.beginPath(); ctx.moveTo(x - length * ux, y - length * uy); ctx.lineTo(x, y); ctx.stroke();
    ctx.shadowBlur = 0;
    point(x, y, 3, fade); star(x, y, 7, fade * .75);
  }
  function draw(t) {
    const { x: cx, top, h, r } = layout;
    const treeStrength = 1 - scatter;
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#050509'; ctx.fillRect(0, 0, width, height);
    drawAurora(t);
    ctx.globalCompositeOperation = 'lighter';
    // Light emanates from the star down to the floor, before the tree and snow are drawn.
    const beamWidth = r * 3.9;
    const beamHeight = h * 1.14;
    ctx.globalAlpha = (.94 + Math.sin(t * .7) * .06) * treeStrength;
    ctx.drawImage(volume, cx + drift.x - beamWidth / 2, top, beamWidth, beamHeight);
    softGlow(cx, top + h * .58, r * 2.1, h * .68, .09 * treeStrength, '216,211,245');
    softGlow(cx, top + h + 16, r * 2, r * .44, .16 * treeStrength, '222,214,247');
    softGlow(cx, top + h * .6, r * 1.65, h * .7, .12 * treeStrength);
    softGlow(cx, top + h * .49, r * 2.4, h * .56, .18 * scatter);
    for (const s of background) point(s.x * width, s.y * height, s.size, .12 + .17 * (.5 + .5 * Math.sin(t * .4 + s.phase)));
    drawMeteor(t, 2, .1, .1); drawMeteor(t, 9.3, .62, .18);

    // Ground is a diffuse pool of reflected light, with thin orbital arcs.
    softGlow(cx, top + h + 14, r * 1.85, r * .34, .65 * treeStrength);
    softGlow(cx, top + h + 8, r * .95, r * .14, .65 * treeStrength, '244,190,229');
    ctx.save(); ctx.translate(cx, top + h + 12); ctx.scale(1, .21);
    for (let ring = 0; ring < 3; ring++) {
      ctx.globalAlpha = [.6, .32, .17][ring] * treeStrength;
      ctx.strokeStyle = '#cbb0e5'; ctx.lineWidth = .7;
      ctx.beginPath(); ctx.ellipse(0, 0, r * (1.12 + ring * .17), r * (1.12 + ring * .17), 0, 0, TAU); ctx.stroke();
    }
    ctx.restore();
    const rotation = rotationClock;
    drawDecorations(rotation, false);
    batching = !!pointRenderer?.available;
    if (batching) pointRenderer.begin();
    for (const p of particles) {
      const amount = particleBlend(p.y);
      const pos = handRepulsion(morphPoint(p.y, p.angle + rotation, p.radius, p.cloudRadius, p.cloudY, amount, p.phase), p);
      const front = (pos.z + 1) * .5;
      const twinkle = .73 + .27 * Math.sin(p.phase + t * .8) ** 6;
      const alpha = (.4 + front * .6) * twinkle * (1 - amount * .22);
      point(pos.x, pos.y, p.size * pos.scale, alpha, p.color);
      if (transition.active && p.trail && amount > .01 && amount < .99) {
        drawParticleTrail(p, rotation, amount, pos);
      }
      if (p.glint) {
        const pulse = Math.max(0, Math.sin(t * .65 + p.phase)) ** 20;
        if (pulse > .06) star(pos.x, pos.y, 6 + pulse * 6, pulse * .65);
      }
    }
    if (batching) { batching = false; pointRenderer.flush(); }
    // A smooth radius avoids the discontinuities of the tiered branch profile.
    // Overlapping line segments form a continuous luminous ribbon, even at the back.
    for (let strand = 0; strand < (treeStrength > .015 ? 2 : 0); strand++) {
      let previousPoint;
      for (let j = 0; j <= 900; j++) {
        const y = j / 900;
        const angle = y * TAU * 4.2 + rotation + strand * .027;
        const pos = project(y, angle, Math.pow(y, .91) * 1.025);
        if (previousPoint) {
          ctx.globalAlpha = (.38 + (pos.z + 1) * .23) * treeStrength ** 2;
          ctx.strokeStyle = strand ? '#fff1ff' : '#efbde1';
          ctx.lineWidth = strand ? .65 : 1.25;
          ctx.beginPath(); ctx.moveTo(previousPoint.x, previousPoint.y); ctx.lineTo(pos.x, pos.y); ctx.stroke();
        }
        if (j % 3 === 0) point(pos.x, pos.y, .9, .55 * treeStrength ** 2, 3);
        previousPoint = pos;
      }
    }
    // Small luminous ornaments, no placeholder photographs in this stage.
    for (let i = 0; i < 28; i++) {
      const y = .26 + i / 28 * .71;
      const pos = morphPoint(y, i * 2.39996 + rotation, treeRadius(y) * .91, 1.4 + (i % 4) * .15, (y - .6) * .8, particleBlend(y));
      const front = (pos.z + 1) * .5;
      const size = (1.6 + (i % 4) * .42) * pos.scale;
      point(pos.x, pos.y, size * 2.2, .12 + front * .14, 3);
      point(pos.x, pos.y, size, .4 + front * .4, i % 3 === 0 ? 0 : 3);
      if (i % 5 === 0) star(pos.x, pos.y, size * 3, .55);
    }
    for (const s of dust) {
      const y = (s.y + t * (.016 + s.z * .023)) % 1.45 - .12;
      const x = cx + (s.x + Math.sin(t * .15 + s.phase) * .08) * r;
      const pos = handRepulsion({ x, y: top + y * h }, s);
      point(pos.x, pos.y, s.size, .24 + s.z * .45);
    }
    // Separate drifting sparks follow the tree silhouette; background snowfall is unchanged.
    for (const p of driftingParticles) {
      const y = (p.y + t * .009) % 1;
      const angle = p.angle + t * p.speed;
      const radius = (.12 + Math.pow(y, .8)) * p.radius;
      const pos = morphPoint(y, angle, radius, radius, y - .5, scatter);
      const sway = Math.sin(t * .45 + p.phase) * 7;
      const shimmer = .45 + .55 * Math.sin(t * .55 + p.phase) ** 2;
      pos.x += sway; pos.y += Math.sin(t * .3 + p.phase) * 9;
      handRepulsion(pos, p);
      point(pos.x, pos.y, p.size * pos.scale, (.26 + (pos.z + 2) * .09) * shimmer, 0);
    }
    drawDecorations(rotation, true);
    if (handField.strength > .01 && !viewer.open) {
      softGlow(handField.x, handField.y, 47, 47, .085 * handField.strength, '179,197,255');
      ctx.save(); ctx.globalAlpha = .2 * handField.strength;
      ctx.strokeStyle = '#e4d3ff'; ctx.lineWidth = .7;
      ctx.beginPath(); ctx.arc(handField.x, handField.y, 28 + Math.sin(t * 2) * 2, 0, TAU); ctx.stroke(); ctx.restore();
    }
    // Reference: a compact warm-white core, swelling bloom and slowly turning rays.
    const pulse = transition.active ? Math.sin(transition.progress * Math.PI) : 0;
    const breath = motion.matches ? .7 : starBreath(t);
    const energy = (.7 + breath * .3) * (1 + pulse * .3);
    const starY = top + h * .49 * scatter;
    const starStrength = 1 - scatter * .48;
    const starX = cx + drift.x;
    softGlow(starX, starY, 125 + breath * 50, 125 + breath * 50, .65 * energy * starStrength);
    softGlow(starX, starY, 34 + breath * 14, 34 + breath * 14, energy * starStrength, '255,239,219');
    // Restore the original strong, fixed-axis cross; even at the trough its
    // dimensions stay above half the original, with a restrained breathing range.
    const crossScale = .72 + breath * .28;
    softGlow(starX, starY, 400 * crossScale, 3.5, energy * starStrength);
    softGlow(starX, starY, 310 * crossScale, 1.1, energy * starStrength);
    softGlow(starX, starY, 3.5, 165 * crossScale, energy * starStrength);
    softGlow(starX, starY, 1.1, 125 * crossScale, energy * starStrength);
    ctx.save(); ctx.translate(starX, starY);
    ctx.rotate(motion.matches ? -.35 : -.5 + t * .14);
    const rayLength = (125 + 40 * breath) * starStrength;
    for (let ray = 0; ray < 4; ray++) {
      ctx.save(); ctx.rotate(ray * Math.PI / 4);
      const primary = ray % 2 === 0;
      const length = rayLength * (primary ? 1 : .52);
      ctx.globalAlpha = energy * starStrength * (primary ? .45 : .2);
      ctx.drawImage(starRay, -length, primary ? -12 : -8, length * 2, primary ? 24 : 16);
      ctx.restore();
    }
    ctx.restore();
    point(starX, starY, (5.6 + breath * 2.4) * starStrength, energy);
    star(starX, starY, (18 + breath * 8) * starStrength, energy);
    if (transition.active) drawTransitionWave(cx, top, h, r);
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  }
  function drawTransitionWave(cx, top, h, r) {
    const p = transition.progress;
    const extent = Math.hypot(width, height) * .95;
    const energy = Math.sin(p * Math.PI) ** 2;
    const y = top + h * .49 * scatter;
    // Multiple expanding shock fronts reach beyond the viewport; return reverses their flow.
    for (let ring = 0; ring < 3; ring++) {
      const phase = clamp((p - ring * .085) / (1 - ring * .085));
      const radius = (transition.to ? phase : 1 - phase) * extent;
      ctx.save(); ctx.translate(cx, y); ctx.scale(1, .57 + ring * .12);
      ctx.globalAlpha = energy * (.33 - ring * .075);
      ctx.strokeStyle = ring % 2 ? '#bfcfff' : '#f5d6ff'; ctx.lineWidth = 1.7 - ring * .3;
      ctx.shadowColor = '#d4a7f8'; ctx.shadowBlur = 22;
      ctx.beginPath(); ctx.arc(0, 0, Math.max(1, radius), 0, TAU); ctx.stroke(); ctx.restore();
    }
    softGlow(cx, y, width * .6, height * .65, .16 * energy);
    softGlow(cx, y, width * .75, 4 + energy * 9, .45 * energy);
    // Short curved wisps accompany the light wave; their edges dissolve into soft bloom.
    for (let i = 0; i < 48; i++) {
      const a = i * 2.39996 + .2;
      const phase = transition.to ? p : 1 - p;
      const distance = (phase ** 1.4) * extent * (.55 + (i % 9) * .065);
      const length = 5 + energy * (7 + (i % 5) * 3);
      const x = cx + Math.cos(a) * distance;
      const yy = y + Math.sin(a) * distance * .7;
      for (let j = 0; j < 10; j++) {
        const f = j / 9, curve = a + f * .18;
        point(x + Math.cos(curve) * length * f, yy + Math.sin(curve) * length * f * .7,
          .8 + f * .6, energy * .075 * f * f);
      }
    }
  }
  function photoPosition(index, rotation, amount) {
    const y = .25 + index / photos.length * .68;
    const [ax, ay, az] = photoAnchors[index];
    const cloudRadius = Math.hypot(ax, az) * 1.75;
    const cloudAngle = Math.atan2(az, ax) + rotation;
    // Same centre, angular velocity, perspective and transition path as ordinary particles.
    return morphPoint(y, index * 2.17 + .8 + rotation, treeRadius(y) * 1.08,
      cloudRadius, ay * .53, amount, index * 1.7, cloudAngle);
  }
  function drawDecorations(rotation, foreground) {
    for (let i = 0; i < 19; i++) {
      const y = .3 + i / 19 * .64;
      const amount = particleBlend(y);
      const pos = morphPoint(y, i * 2.39996 + rotation, treeRadius(y) * 1.02, 1.3 + (i % 4) * .18, (y - .58) * 1.2, amount);
      const frontWeight = smooth((pos.z + .34) / .62);
      const layerWeight = foreground ? frontWeight : 1 - frontWeight;
      if (layerWeight < .002) continue;
      const visibility = .28 + .7 * frontWeight;
      const dissolve = 1 - Math.abs(frontWeight * 2 - 1);
      const size = Math.max(24, layout.h * .074) * pos.scale * (.8 + .24 * (.5 + .5 * Math.sin(i * 7.3)));
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = visibility * layerWeight * (1 - amount * .82) * (1 - dissolve * .22);
      ctx.save(); ctx.translate(pos.x, pos.y);
      const orbit = i * 2.39996 + rotation;
      ctx.rotate(Math.sin(i * 3) * .3 + Math.sin(clock * .7 + i * 2.1) * .055);
      ctx.scale(.68 + .32 * Math.abs(Math.cos(orbit + i * .6)), 1);
      ctx.strokeStyle = '#e6c7d9'; ctx.lineWidth = .6; ctx.beginPath(); ctx.moveTo(0, -size * .6); ctx.lineTo(0, -size * .3); ctx.stroke();
      ctx.drawImage(decorations[i % decorations.length], -size / 2, -size / 2, size, size); ctx.restore();
      if (dissolve > .01) {
        ctx.globalCompositeOperation = 'lighter';
        for (let mote = 0; mote < 12; mote++) {
          const a = mote * 2.39996 + i + clock * .11;
          const spread = size * (.22 + dissolve * .5) * (.35 + (mote % 5) * .16);
          const x = pos.x + Math.cos(a) * spread;
          const y = pos.y + Math.sin(a) * spread - dissolve * size * .22;
          const glowSize = 3 + (mote % 3);
          ctx.globalAlpha = dissolve * visibility * layerWeight * .42 * (1 - amount * .82);
          ctx.drawImage(ornamentDust[i % 3], x - glowSize, y - glowSize, glowSize * 2, glowSize * 2);
        }
      }
    }
    const photoParticles = photos.map((image, i) => {
      const y = .25 + i / photos.length * .68;
      const amount = particleBlend(y);
      const pos = photoPosition(i, rotation, amount);
      return { image, i, amount, pos };
    }).sort((a, b) => a.pos.z - b.pos.z);
    for (const { image, i, amount, pos } of photoParticles) {
      if ((pos.z >= -.08) !== foreground) continue;
      const size = Math.max(19, layout.h * .049) * pos.scale * (1 + amount * .65);
      const hit = photoButtons[i];
      hit.style.width = `${size * 1.18}px`; hit.style.height = `${size * 1.4}px`;
      hit.style.transform = `translate(${pos.x - size * .59}px,${pos.y - size * .7}px)`;
      hit.style.zIndex = Math.round((pos.z + 4) * 100);
      hit.disabled = transition.active || viewer.open;
      hit.style.visibility = transition.active || selectedPhoto === i ? 'hidden' : 'visible';
      if (selectedPhoto === i) continue;
      const depth = clamp((pos.z + 1.8) / 3.6);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = lerp(foreground ? .98 : .5, .55 + depth * .43, amount);
      const orbitAngle = Math.atan2(photoAnchors[i][2], photoAnchors[i][0]) + rotation;
      ctx.save(); ctx.translate(pos.x, pos.y);
      ctx.rotate(Math.sin(i * 6) * .16 + Math.sin(orbitAngle) * .12 * amount);
      // Subtle foreshortening and shear give the paper a changing orientation in space.
      ctx.transform(1 - amount * .12 * Math.sin(orbitAngle) ** 2,
        Math.sin(orbitAngle + .5) * .035 * amount, Math.cos(orbitAngle) * .065 * amount, 1, 0, 0);
      ctx.shadowColor = '#f5d8ff'; ctx.shadowBlur = lerp(foreground ? 8 : 2, 2 + depth * 7, amount);
      if (hoveredPhoto === i && !transition.active) {
        ctx.save(); ctx.globalAlpha = .95; ctx.shadowBlur = 18; ctx.strokeStyle = '#fff0ff'; ctx.lineWidth = 1.2;
        ctx.strokeRect(-size * .59, -size * .65, size * 1.18, size * 1.43); ctx.restore();
      }
      ctx.fillStyle = '#f9f1f0'; ctx.fillRect(-size * .5, -size * .56, size, size * 1.24); ctx.shadowBlur = 0;
      if (image.complete && image.naturalWidth) {
        ctx.drawImage(photoThumbnail(image), -size * .42, -size * .48, size * .84, size * .91);
      }
      ctx.fillStyle = '#a3919d'; ctx.fillRect(-size * .24, size * .53, size * .48, .6);
      ctx.restore();
    }
    ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 1;
  }
  function animate(ms) {
    requestAnimationFrame(animate);
    if (document.hidden) {
      previous = ms; lastFrame = ms;
      frameMetrics.start = ms; frameMetrics.frames = 0; frameMetrics.total = 0;
      frameMetrics.worst = 0; frameMetrics.transition = false; slowWindows = 0;
      return;
    }
    // Carry the remainder forward, avoiding the old skip-every-other-frame 30fps cap.
    const frameInterval = 1000 / 60;
    const elapsed = ms - lastFrame;
    if (elapsed < frameInterval) return;
    lastFrame = ms - elapsed % frameInterval;
    const delta = previous ? Math.min((ms - previous) / 1000, .25) : 0;
    previous = ms;
    if (!motion.matches) clock += delta;
    if (!motion.matches) rotationClock += delta * .045 * sceneSettings.rotation / 25;
    if (transition.active) {
      transition.progress = motion.matches ? 1 : clamp((clock - transition.start) / transition.duration);
      scatter = lerp(transition.from, transition.to, smooth(transition.progress));
      if (transition.progress >= 1) {
        scatter = transition.to; transition.active = false;
        scatterButton.disabled = scatter === 1;
        gatherButton.disabled = scatter === 0;
        nearestButton.disabled = false;
        status.textContent = scatter ? '星云 · 缓慢旋转' : '圣诞树';
      }
    }
    const damping = 1 - Math.exp(-delta * .85);
    handField.response = 1 - Math.exp(-delta * 10);
    handField.strength += ((viewer.open ? 0 : handField.target) - handField.strength) * (1 - Math.exp(-delta * 8));
    drift.x += (pointer.x - drift.x) * damping;
    drift.y += (pointer.y - drift.y) * damping;
    const renderStart = performance.now();
    draw(clock);
    const renderTime = performance.now() - renderStart;
    if (transition.active) {
      transitionMetrics.frames++; transitionMetrics.total += renderTime;
      transitionMetrics.worst = Math.max(transitionMetrics.worst, renderTime);
    } else if (transitionMetrics.frames) {
      canvas.dataset.transitionPerformance = JSON.stringify({
        direction: transition.to ? 'scatter' : 'gather',
        renderMs: +(transitionMetrics.total / transitionMetrics.frames).toFixed(1),
        worstMs: +transitionMetrics.worst.toFixed(1), frames: transitionMetrics.frames
      });
      transitionMetrics.frames = 0;
    }
    frameMetrics.frames++; frameMetrics.total += renderTime;
    frameMetrics.worst = Math.max(frameMetrics.worst, renderTime);
    frameMetrics.transition ||= transition.active;
    if (ms - frameMetrics.start >= 1000) {
      const fps = Math.round(frameMetrics.frames * 1000 / (ms - frameMetrics.start));
      const renderMs = frameMetrics.total / Math.max(1, frameMetrics.frames);
      canvas.dataset.performance = JSON.stringify({
        fps,
        renderMs: +renderMs.toFixed(1),
        worstMs: +frameMetrics.worst.toFixed(1), transition: frameMetrics.transition,
        particles: particles.length, pixelRatio, resolutionScale,
        renderer: pointRenderer?.available ? 'WebGL batch' : 'Canvas'
      });
      // Require sustained pressure, ignore startup/background throttling, and never
      // recreate particles or reset the current transition when adapting resolution.
      measuredWindows++;
      if (sceneSettings.quality === 'auto' && measuredWindows > 3 && document.hasFocus() && fps >= 15) {
        slowWindows = (fps < 50 || renderMs > 18) ? slowWindows + 1 : 0;
        if (slowWindows >= 3 && resolutionScale > .65) {
          resolutionScale = Math.max(.65, resolutionScale * .85);
          slowWindows = 0; resizeSurfaces();
        }
      } else slowWindows = 0;
      frameMetrics.start = ms; frameMetrics.frames = 0; frameMetrics.total = 0;
      frameMetrics.worst = 0; frameMetrics.transition = false;
    }
  }
  addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse' || motion.matches) return;
    pointer.x = (e.clientX / width - .5) * 5;
    pointer.y = (e.clientY / height - .5) * 3;
  });
  addEventListener('resize', resize);
  canvas.addEventListener('dblclick', () => {
    if (document.querySelector('#panel').open || viewer.open || transition.active) return;
    beginTransition(scatter > .5 ? 0 : 1);
  });
  // Shared scene actions for the local hand-tracking input adapter.
  window.christmasScene = Object.freeze({
    getPhotos: () => photos.map((image, index) => ({ src: image.src, title: photoCopy[index][0], description: photoCopy[index][1] })),
    async updatePhoto(index, value) {
      if (!Number.isInteger(index) || index < 0 || index >= photos.length) throw new Error('照片位置不存在');
      if (value.src && value.src !== photos[index].src) {
        const image = new Image(); image.src = value.src; await image.decode(); photos[index] = image;
      }
      if (typeof value.title === 'string') photoCopy[index][0] = value.title.trim().slice(0, 24) || `照片 ${index + 1}`;
      if (typeof value.description === 'string') photoCopy[index][1] = value.description.slice(0, 120);
      photoButtons[index].setAttribute('aria-label', `查看照片：${photoCopy[index][0]}`);
      photoButtons[index].title = `${photoCopy[index][0]} · 点击放大`;
      photoButtons[index].firstElementChild.textContent = photoCopy[index][0];
      if (selectedPhoto === index) fillPhoto(index);
    },
    setSettings(value) {
      const oldQuality = sceneSettings.quality;
      if (['auto', 'smooth', 'fine'].includes(value.quality)) sceneSettings.quality = value.quality;
      if (Number.isFinite(value.brightness)) sceneSettings.brightness = Math.max(20, Math.min(100, value.brightness));
      if (Number.isFinite(value.rotation)) sceneSettings.rotation = Math.max(0, Math.min(75, value.rotation));
      if (typeof value.meteors === 'boolean') sceneSettings.meteors = value.meteors;
      if (oldQuality !== sceneSettings.quality) {
        resolutionScale = 1; slowWindows = 0; measuredWindows = 0; resize();
      }
    },
    getState: () => ({ mode: scatter > .95 ? 'cloud' : 'tree', transitioning: transition.active || closingPhoto, viewerOpen: viewer.open }),
    scatter: () => beginTransition(1),
    gather: () => { if (viewer.open) resetPhotoViewer(); hoveredPhoto = -1; beginTransition(0); },
    clearPoint: () => { hoveredPhoto = -1; handField.target = 0; },
    setHandCursor(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      handField.x = x; handField.y = y; handField.target = viewer.open ? 0 : 1;
    },
    toggleGesturePhoto() {
      if (transition.active || closingPhoto) return false;
      if (viewer.open) { closePhoto(); return true; }
      return this.selectPointedOrNearest();
    },
    pointAt(x, y, keepTarget = false) {
      if (transition.active || viewer.open || document.querySelector('#panel').open || scatter < .95) { hoveredPhoto = -1; return -1; }
      if (keepTarget && hoveredPhoto >= 0) return hoveredPhoto;
      let picked = -1, best = Infinity;
      photos.forEach((_, index) => {
        const pos = photoPosition(index, rotationClock, scatter);
        const radius = Math.max(26, layout.h * .049 * pos.scale * 1.05);
        const distance = Math.hypot(x - pos.x, y - pos.y);
        const score = distance / radius - pos.z * .025;
        if (distance < radius && score < best) { picked = index; best = score; }
      });
      hoveredPhoto = picked; return picked;
    },
    selectPointedOrNearest() {
      if (transition.active || viewer.open || scatter < .95) return false;
      const index = hoveredPhoto >= 0 ? hoveredPhoto : nearestPhotoIndex();
      if (index < 0) return false;
      openPhoto(index); return true;
    }
  });
  resize(); requestAnimationFrame(animate);
})();




