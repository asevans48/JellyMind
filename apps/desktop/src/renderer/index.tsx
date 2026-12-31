import '@fontsource-variable/inter/index.css';
import '@fontsource-variable/manrope/index.css';
import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import './style.css';

// Only there do the window's own buttons lie on the bar with the tabs.
document.documentElement.classList.toggle('mac', navigator.platform.startsWith('Mac'));
const root = document.getElementById('root');
if (root) createRoot(root).render(<App />);
