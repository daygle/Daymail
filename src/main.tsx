import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/manrope/index.css';
import './styles/index.css';
import App from './App';
import { ComposeWindow } from './ComposeWindow';

const isComposeWindow = new URLSearchParams(window.location.search).has('composeWindow');

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isComposeWindow ? <ComposeWindow /> : <App />}</StrictMode>,
);
