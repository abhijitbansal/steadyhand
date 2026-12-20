import '@fontsource-variable/mona-sans/standard.css';
import '@fontsource-variable/source-serif-4/wght.css';
import './style.css';
import { fitText, startScroll, watchReveals } from './engine.js';
import { mountNever, mountStage } from './stage.js';

startScroll();
mountStage(document.querySelector('#top'));
mountNever(document.querySelector('#never'));
watchReveals();
document.querySelectorAll('[data-fit]').forEach(fitText);

// A film plays only when asked; starting one pauses the other.
const films = [...document.querySelectorAll('video')];
films.forEach((film) => film.addEventListener('play', () => films.forEach((other) => other !== film && other.pause())));
