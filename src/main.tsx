import React from 'react';
import ReactDOM from 'react-dom/client';
import { preloadActivityData } from './core/hooks/useActivities';
import App from './App';

// Start fetching compact activity metadata immediately in parallel with lazy theme chunks.
preloadActivityData();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
