import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { installTauriBridgeIfNeeded } from './lib/tauriIpcBridge';
import './styles/globals.css';

installTauriBridgeIfNeeded();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
