// Troca de tema como uma gota no meio da tela: uma única ondinha se abre e já deixa a cor nova atrás dela.
// A tela nova aparece dentro de um círculo; um filtro SVG com um anel fino acompanha a borda e dobra de leve o que está embaixo.
const SIZE = 256;        // mapa do anel, gerado uma vez e só esticado depois
const RIM = 0.9;         // onde fica a borda da onda dentro do mapa (0 = centro, 1 = lado)
const WIDTH = 0.04;      // espessura da onda
const DURATION = 1300;
let map: string | null = null;

const bump = (d: number, width: number) => Math.exp(-(d * d) / (2 * width * width));

/** Um só mapa: vermelho e verde guardam o desvio (128 = parado) e azul guarda o brilho. */
function makeMap() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(SIZE, SIZE);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const dx = (x + 0.5) / SIZE * 2 - 1, dy = (y + 0.5) / SIZE * 2 - 1;
    const d = Math.hypot(dx, dy) - RIM, angle = Math.atan2(dy, dx), i = (y * SIZE + x) * 4;
    // Empurra só para fora: a borda ondula sem virar um aro duplo, e nunca busca imagem além da tela.
    const push = -bump(d, WIDTH);
    const shine = bump(d + WIDTH * 0.4, WIDTH * 0.55) * (0.5 + 0.5 * Math.cos(angle + 2.2));
    image.data[i] = 128 + 127 * push * Math.cos(angle);
    image.data[i + 1] = 128 + 127 * push * Math.sin(angle);
    image.data[i + 2] = 255 * shine;
    image.data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return canvas.toDataURL();
}

function makeFilter(width: number, height: number) {
  map ??= makeMap();
  const host = document.createElement('div');
  Object.assign(host.style, { position: 'fixed', width: '0', height: '0', overflow: 'hidden' });
  host.innerHTML = `<svg width="0" height="0" aria-hidden="true"><filter id="nb-water" x="0" y="0" width="${width}" height="${height}"
    filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
    <feFlood flood-color="rgb(128,128,0)" result="still"/>
    <feImage href="${map}" preserveAspectRatio="none" result="ring"/>
    <feMerge result="map"><feMergeNode in="still"/><feMergeNode in="ring"/></feMerge>
    <feDisplacementMap in="SourceGraphic" in2="map" xChannelSelector="R" yChannelSelector="G" scale="0" result="bent"/>
    <feColorMatrix in="map" type="matrix" values="0 0 0 0 .86  0 0 0 0 .93  0 0 0 0 1  0 0 0 0 0" result="glow"/>
    <feMerge><feMergeNode in="bent"/><feMergeNode in="glow"/></feMerge></filter></svg>`;
  document.body.appendChild(host);
  const ring = host.querySelector('feImage')!, lens = host.querySelector('feDisplacementMap')!, glow = host.querySelector('feColorMatrix')!;
  return {
    set(x: number, y: number, radius: number, bend: number, shine: number) {
      const half = radius / RIM;
      ring.setAttribute('x', String(x - half)); ring.setAttribute('y', String(y - half));
      ring.setAttribute('width', String(half * 2)); ring.setAttribute('height', String(half * 2));
      lens.setAttribute('scale', bend.toFixed(1));
      glow.setAttribute('values', `0 0 0 0 .86  0 0 0 0 .93  0 0 0 0 1  0 0 ${shine.toFixed(3)} 0 0`);
    },
    remove: () => host.remove(),
  };
}

/** Sai devagar do centro, abre com calma e termina sem freada. */
const EASING = 'cubic-bezier(.45, .05, .55, .95)';
let running: ViewTransition | null = null;

export function splash(apply: () => void) {
  const root = document.documentElement;
  running?.skipTransition();
  const x = innerWidth / 2, y = innerHeight / 2;
  // Passa um pouco dos cantos, para a onda sair inteira da tela.
  const reach = Math.hypot(x, y) * 1.1;
  // Só o Chromium aplica filtro SVG à transição; nos outros a cor abre com a borda lisa.
  const water = 'userAgentData' in navigator ? makeFilter(innerWidth, innerHeight) : null;
  root.toggleAttribute('data-water', true);
  const transition = document.startViewTransition(apply);
  running = transition;
  void transition.ready.then(() => {
    // O recorte fica só na camada da transição: a página não é recalculada a cada quadro.
    const open = root.animate({ clipPath: [`circle(2px at ${x}px ${y}px)`, `circle(${reach}px at ${x}px ${y}px)`] },
      { duration: DURATION, easing: EASING, fill: 'both', pseudoElement: '::view-transition-new(root)' });
    const frame = () => {
      const t = open.effect?.getComputedTiming().progress;
      if (running !== transition || !water || t == null) return;
      const radius = 2 + (reach - 2) * t;
      water.set(x, y, radius, Math.min(30, 6 + radius * 0.07), 0.3 * Math.min(1, t * 8, (1 - t) * 5));
      if (t < 1) requestAnimationFrame(frame);
    };
    frame();
  }, () => { /* transição pulada: o tema já trocou */ });
  void transition.finished.finally(() => {
    water?.remove();
    if (running !== transition) return;
    running = null;
    root.removeAttribute('data-water');
  });
}
