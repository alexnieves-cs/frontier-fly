import './docs.css';
import { startDocs } from './page';

const root = document.querySelector('#app');
if (root instanceof HTMLElement) startDocs(root);
