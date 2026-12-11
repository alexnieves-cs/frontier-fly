import './build.css';
import { startBuild } from './page';

const root = document.querySelector('#app');
if (root instanceof HTMLElement) startBuild(root);
