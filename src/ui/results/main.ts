import './results.css';
import { startResults } from './page';

const root = document.querySelector('#app');
if (root instanceof HTMLElement) void startResults(root);
