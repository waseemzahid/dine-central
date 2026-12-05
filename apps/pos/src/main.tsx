import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import '@fontsource-variable/dm-sans';
import './index.css';
import { useRealtime } from './lib/realtime';
import { useSession } from './lib/session';

import { KitchenPage } from './pages/KitchenPage';
import { LoginPage } from './pages/LoginPage';
import { PosPage } from './pages/PosPage';
import { PrintBillPage } from './pages/PrintBillPage';
import { PrintKotPage } from './pages/PrintKotPage';
import { PrintShiftPage } from './pages/PrintShiftPage';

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

/** Chefs only take tickets; they land on the kitchen display. */
function Till() {
  const role = useSession((s) => s.session?.user.role);
  return role === 'CHEF' ? <Navigate to="/kitchen" replace /> : <PosPage />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/"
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
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
