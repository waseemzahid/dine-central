import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/lexend';
import '../index.css';
import { CardPage, JoinPage } from './LoyaltyPages';
import { FeedbackPage } from './FeedbackPage';
import { MenuPage } from './MenuPage';
import { Shell } from './ui';
import { tr } from '../lib/i18n';

/**
 * Pages guests open on their own phones, without signing in (Days 31-35). A bundle of its own
 * (guest.html), so a guest on mobile data never downloads the till.
 *
 *   /m/:slug             the QR menu; ?table=<code> from a table's sticker can also order
 *   /j/:slug             join the loyalty programme (the restaurant's one QR poster)
 *   /c/:token            the guest's loyalty card
 *   /f/:token            the after-meal feedback question
 */
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/m/:slug" element={<MenuPage />} />
          <Route path="/j/:slug" element={<JoinPage />} />
          <Route path="/c/:token" element={<CardPage />} />
          <Route path="/f/:token" element={<FeedbackPage />} />
          <Route
            path="*"
            element={
              <Shell>
                <p className="py-20 text-center text-muted">
                  {tr('This link is not right. Please scan the code again.')}
                </p>
              </Shell>
            }
          />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
