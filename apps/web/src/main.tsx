import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/base.css';
import { App } from './App';

// For the browser tests until the screens come in step 06: open the PC's copy by hand.
if (import.meta.env.DEV) {
  Object.assign(window, {
    __divhelp: { openLocalData: () => import('./local/browser.js').then((m) => m.openLocalData()) },
  });
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element in index.html');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
