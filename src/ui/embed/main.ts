import './embed.css';
import { startPlayer } from './player';

const root = document.querySelector('#app');
if (root instanceof HTMLElement) startPlayer(root, new URLSearchParams(location.search));
