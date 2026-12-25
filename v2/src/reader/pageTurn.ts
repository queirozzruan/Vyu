import { make } from '../dom';

export function mountPageTurn(stage: HTMLElement) {
  const layer = make('div', 'page-turn');
  layer.setAttribute('aria-hidden', 'true');
  stage.after(layer);
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let animation: Animation | undefined;

  function cancel(): void {
    animation?.cancel();
    animation = undefined;
    layer.replaceChildren();
  }

  function play(page: HTMLElement | undefined, hinge: 'left' | 'right'): void {
    cancel();
    if (motion.matches || !(page instanceof HTMLImageElement || page instanceof HTMLCanvasElement)) return;
    const bounds = stage.getBoundingClientRect();
    const rect = page.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.width > stage.clientWidth || rect.height > stage.clientHeight) return;

    const leaf = make('div', 'turn-leaf');
    leaf.style.left = `${rect.left - bounds.left}px`;
    leaf.style.top = `${rect.top - bounds.top}px`;
    leaf.style.width = `${rect.width}px`;
    leaf.style.height = `${rect.height}px`;
    leaf.style.transformOrigin = `${hinge} center`;
    leaf.classList.toggle('hinge-right', hinge === 'right');
    const degrees = hinge === 'left' ? -1 : 1;
    leaf.append(page);
    layer.append(leaf);
    const turn = leaf.animate([
      { transform: 'perspective(1500px) rotateY(0deg)', opacity: 1 },
      { transform: `perspective(1500px) rotateY(${degrees * 58}deg)`, opacity: 1, offset: .52 },
      { transform: `perspective(1500px) rotateY(${degrees * 92}deg)`, opacity: 0 },
    ], { duration: 330, easing: 'cubic-bezier(.32,.05,.2,1)' });
    animation = turn;
    turn.onfinish = () => { if (animation === turn) cancel(); };
  }

  motion.addEventListener('change', cancel);
  return { play, cancel };
}
