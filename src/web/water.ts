// Troca de tema: a cor nova se abre do meio da tela com a borda desfocada, rápida e macia, como nos aparelhos da Apple.
// Só a máscara da camada da transição cresce (a borda macia fica no CSS): a página não é recalculada a cada quadro.
const DURATION = 620;
const EASING = 'cubic-bezier(.32, .72, 0, 1)';   // sai na hora do clique e assenta sem freada
const SOLID = 0.55;                              // parte cheia da máscara; o resto é a borda que se desfaz
let running: ViewTransition | null = null;

export function splash(apply: () => void) {
  running?.skipTransition();
  const size = 2 * Math.hypot(innerWidth / 2, innerHeight / 2) / SOLID;
  const root = document.documentElement;
  // Sem isto, campos e botões trocam de cor cada um no seu tempo, por dentro da abertura.
  root.toggleAttribute('data-switching', true);
  const transition = document.startViewTransition(apply);
  running = transition;
  void transition.ready.then(() => {
    root.animate({ maskSize: ['0px 0px', `${size}px ${size}px`] },
      { duration: DURATION, easing: EASING, fill: 'both', pseudoElement: '::view-transition-new(root)' });
  }, () => { /* transição pulada: o tema já trocou */ });
  void transition.finished.finally(() => {
    if (running !== transition) return;
    running = null;
    root.removeAttribute('data-switching');
  });
}
