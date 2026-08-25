import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { applyTheme, readStoredTheme } from './store/useTheme';
import './index.css';

// Applied before the first render, not inside a component effect — an
// effect would paint the default theme first and only swap to the saved
// one a tick later, which is exactly the flash this is meant to avoid.
applyTheme(readStoredTheme());

const el = document.getElementById('root');
if (!el) throw new Error('#root missing from index.html');

createRoot(el).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
