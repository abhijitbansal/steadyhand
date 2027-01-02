import '@fontsource-variable/mona-sans/standard.css';
import '@fontsource-variable/source-serif-4/wght.css';
import './style.css';
import './clip.css';
import { mountClip, mountCopy } from './clip.js';
import { fitText, startScroll, watchReveals } from './engine.js';
import { mountNever, mountStage } from './stage.js';

// If the scroll scenes fail, drop the .js class so every section shows as plain content instead of waiting to be revealed.
try {
  startScroll();
  mountStage(document.querySelector('#top'));
  mountNever(document.querySelector('#never'));
  mountClip(document.querySelector('[data-clip]'));
  watchReveals();
} catch (error) {
  document.documentElement.classList.remove('js');
  console.error('Steadyhand: scroll scenes failed, showing the page without them.', error);
}
mountCopy(document.querySelector('#commands'));
document.querySelectorAll('[data-fit]').forEach(fitText);

// A film plays only when asked; starting one pauses the other.
const films = [...document.querySelectorAll('video')];
films.forEach((film) => film.addEventListener('play', () => films.forEach((other) => other !== film && other.pause())));
