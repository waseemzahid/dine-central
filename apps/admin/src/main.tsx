import { PASSWORD_ROLES } from '@dine/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import '@fontsource-variable/dm-sans';
import './index.css';
import { Layout } from './components/Layout';
import { landingFor } from './lib/landing';
import { useSession } from './lib/session';
import { BillingPage } from './pages/BillingPage';
import { CalendarPage } from './pages/CalendarPage';
import { MenuPage } from './pages/MenuPage';
import { ReservationsPage } from './pages/ReservationsPage';

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: 1 } },
});

/** Leaves this app for another page on the same address (sign-in, till, kitchen). */
function Leave({ to }: { to: string }) {
  useEffect(() => window.location.replace(to), [to]);
  return null;
}

/**
 * The back office uses the shared sign-in page at /login. Owners and managers stay here;
 * anyone else who opens /admin is sent to their own screen.
 */
function RequireManager({ children }: { children: ReactNode }) {
  const session = useSession((s) => s.session);
  if (!session) return <Leave to="/login" />;
  if (!PASSWORD_ROLES.includes(session.user.role))
    return <Leave to={landingFor(session.user.role)} />;
  return children;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {/* Served under /admin on the same address as the till. */}
      <BrowserRouter basename="/admin">
        <Routes>
          <Route path="/login" element={<Leave to="/login" />} />
          <Route
            element={
              <RequireManager>
                <Layout />
              </RequireManager>
            }
          >
            <Route path="/menu" element={<MenuPage />} />
            <Route path="/billing" element={<BillingPage />} />
            <Route path="/reservations" element={<ReservationsPage />} />
            <Route path="/calendar" element={<CalendarPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/menu" replace />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
