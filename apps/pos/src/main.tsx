import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/lexend';
import './index.css';
import { registerServiceWorker } from './lib/pwa';
import { landingFor } from './lib/landing';
import { useRealtime } from './lib/realtime';
import { useSession } from './lib/session';

import { KitchenPage } from './pages/KitchenPage';
import { LoginPage } from './pages/LoginPage';
import { PosPage } from './pages/PosPage';
import { PrintBillPage } from './pages/PrintBillPage';
import { PrintKotPage } from './pages/PrintKotPage';
import { PrintShiftPage } from './pages/PrintShiftPage';
import { PrintTestPage } from './pages/PrintTestPage';
import { RiderPage } from './pages/RiderPage';
import { SignupPage } from './pages/SignupPage';
import { WelcomePage } from './pages/WelcomePage';

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: 1 } },
});

/** Signed-in screens: one live socket for the restaurant while any of them is open. */
function RequireSession({ children }: { children: ReactNode }) {
  const session = useSession((s) => s.session);
  return session ? <Live>{children}</Live> : <Navigate to="/login" replace />;
}
/** Print slips: signed in, but no live connection of their own (they print and close). */
function Signed({ children }: { children: ReactNode }) {
  const session = useSession((s) => s.session);
  return session ? children : <Navigate to="/login" replace />;
}
function Live({ children }: { children: ReactNode }) {
  useRealtime();
  return children;
}

/**
 * The till is at /pos: / is the DineLume website (index.html), a page of its own.
 * Chefs only take tickets and riders only deliver: each has a screen of their own.
 */
function Till() {
  const role = useSession((s) => s.session?.user.role);
  if (role === 'CHEF' || role === 'RIDER') return <Navigate to={landingFor(role)} replace />;
  return <PosPage />;
}

registerServiceWorker();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/welcome/:token" element={<WelcomePage />} />
          <Route
            path="/pos"
            element={
              <RequireSession>
                <Till />
              </RequireSession>
            }
          />
          <Route
            path="/kitchen"
            element={
              <RequireSession>
                <KitchenPage />
              </RequireSession>
            }
          />
          <Route
            path="/rider"
            element={
              <RequireSession>
                <RiderPage />
              </RequireSession>
            }
          />
          <Route
            path="/print/kot/:id"
            element={
              <Signed>
                <PrintKotPage />
              </Signed>
            }
          />
          <Route
            path="/print/bill/:id"
            element={
              <Signed>
                <PrintBillPage />
              </Signed>
            }
          />
          <Route
            path="/print/shift/:id"
            element={
              <Signed>
                <PrintShiftPage />
              </Signed>
            }
          />
          <Route
            path="/print/test"
            element={
              <Signed>
                <PrintTestPage />
              </Signed>
            }
          />
          <Route path="*" element={<Navigate to="/pos" replace />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
