import './styles/index.css';
import { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { useTheme } from './hooks/useTheme';
import Index from './pages/index';

const Summary = lazy(() => import('./pages/summary'));

export default function ClassicTheme() {
  const { theme } = useTheme();
  return (
    <div className="classic-theme" data-theme={theme}>
      {/* Keep remote font stylesheets out of Vite's blocking theme CSS preload. */}
      <link
        rel="stylesheet"
        fetchPriority="low"
        href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:ital,wght@0,100..700;1,100..700&display=swap"
      />
      <link
        rel="stylesheet"
        fetchPriority="low"
        href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:ital,wght@0,100;0,200;0,300;0,400;0,500;0,600;0,700;1,100;1,200;1,300;1,400;1,500;1,600;1,700&display=swap"
      />
      <HelmetProvider>
        <BrowserRouter basename={import.meta.env.BASE_URL}>
          <Suspense fallback={<div>Loading...</div>}>
            <Routes>
              <Route path="/" element={<Index />} />
              <Route path="/summary" element={<Summary />} />
              <Route path="*" element={<Index />} />
            </Routes>
          </Suspense>
        </BrowserRouter>
      </HelmetProvider>
    </div>
  );
}
