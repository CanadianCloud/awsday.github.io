// The strip also works with touch scrolling and without JavaScript.
const strip = document.querySelector('#photo-strip');
const controls = document.querySelector('.photo-controls');
const [previous, next] = controls.querySelectorAll('button');
const status = controls.querySelector('[role="status"]');
const slides = strip.children;
const count = slides.length;

function current() {
  return Math.max(0, Math.min(count - 1, Math.round(strip.scrollLeft / strip.clientWidth)));
}

function show(index) {
  strip.scrollTo({ left: ((index + count) % count) * strip.clientWidth });
}

previous.addEventListener('click', () => show(current() - 1));
next.addEventListener('click', () => show(current() + 1));
strip.addEventListener('keydown', event => {
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  const targets = { ArrowLeft: current() - 1, ArrowRight: current() + 1, Home: 0, End: count - 1 };
  if (!Object.hasOwn(targets, event.key)) return;
  event.preventDefault();
  show(targets[event.key]);
});
strip.addEventListener('scroll', () => {
  const label = (current() + 1) + ' of ' + count;
  if (status.textContent !== label) status.textContent = label;
});
controls.hidden = false;
