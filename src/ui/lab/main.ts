import './lab.css';
import { startLab } from './page';

const root = document.querySelector('#app');
if (root instanceof HTMLElement) startLab(root);
