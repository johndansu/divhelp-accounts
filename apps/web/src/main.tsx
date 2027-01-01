// First: Zod decides on eval as each schema is made, and the live server's policy refuses it.
import '@divhelp/shared/without-eval';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/shell.css';
import './styles/students.css';
import './styles/money.css';
import './styles/bills.css';
import './styles/debtors.css';
import './styles/stock.css';
import './styles/dashboard.css';
import './styles/reports.css';
import { App } from './App';
import { alternateFavicon } from './favicon';
import { registerOfflineWorker } from './offline-worker';

// For the sync browser tests (e2e/sync.spec.ts): the PC's copy, the same one the app opens.
if (import.meta.env.DEV) {
  Object.assign(window, {
    __divhelp: { openLocalData: () => import('./local/browser.js').then((m) => m.openLocalData()) },
  });
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element in index.html');

window.addEventListener('load', registerOfflineWorker);
alternateFavicon();

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
