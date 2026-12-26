import { PASSWORD_ROLES } from '@dine/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/lexend';
import './index.css';
import { registerServiceWorker } from './lib/pwa';
import { Layout } from './components/Layout';
import { Gate } from './components/plan';
import { landingFor } from './lib/landing';
import { useSession } from './lib/session';
import { BillingPage } from './pages/BillingPage';
import { CalendarPage } from './pages/CalendarPage';
import { DashboardPage } from './pages/DashboardPage';
import { DeliveryPage } from './pages/DeliveryPage';
import { FloorPage } from './pages/FloorPage';
import { GuestsPage } from './pages/GuestsPage';
import { InventoryPage } from './pages/InventoryPage';
import { LoyaltyPage } from './pages/LoyaltyPage';
import { LocationsPage } from './pages/LocationsPage';
import { MarketingPage } from './pages/MarketingPage';
import { QrMenuPage } from './pages/QrMenuPage';
import { MenuPage } from './pages/MenuPage';
import { PlanPage } from './pages/PlanPage';
import { PlatformPage } from './pages/PlatformPage';
import { ReservationsPage } from './pages/ReservationsPage';
import { RevenuePage } from './pages/RevenuePage';
import { SetupPage } from './pages/SetupPage';
import { SocialPage } from './pages/SocialPage';
import { StaffPage } from './pages/StaffPage';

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
 * anyone else who opens /manage is sent to their own screen.
 */
function RequireManager({ children }: { children: ReactNode }) {
  const session = useSession((s) => s.session);
  if (!session) return <Leave to="/login" />;
  if (!PASSWORD_ROLES.includes(session.user.role))
    return <Leave to={landingFor(session.user.role)} />;
  return children;
}

/**
 * One build, two addresses. /admin is DineLume's super-admin panel only, with its own sign-in;
 * /manage is the restaurant owners' back office. Older links to /admin/<page> (before the
 * owners moved to /manage) are sent to the same page there.
 */
function SuperAdmin() {
  const rest = window.location.pathname.replace(/^\/admin\/?/, '').replace(/\/$/, '');
  useEffect(() => {
    document.title = 'DineLume Super admin';
  }, []);
  if (rest === 'platform') return <Leave to="/admin" />;
  if (rest) return <Leave to={`/manage/${rest}${window.location.search}`} />;
  return (
    <BrowserRouter basename="/admin">
      <PlatformPage />
    </BrowserRouter>
  );
}
const superAdmin = /^\/admin(\/|$)/.test(window.location.pathname);

registerServiceWorker();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {superAdmin ? (
        <SuperAdmin />
      ) : (
        <BrowserRouter basename="/manage">
          <Routes>
            <Route path="/login" element={<Leave to="/login" />} />
            <Route
              path="/setup"
              element={
                <RequireManager>
                  <SetupPage />
                </RequireManager>
              }
            />
            <Route
              element={
                <RequireManager>
                  <Layout />
                </RequireManager>
              }
            >
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/menu" element={<MenuPage />} />
              <Route path="/billing" element={<BillingPage />} />
              <Route path="/reservations" element={<ReservationsPage />} />
              <Route path="/floor" element={<FloorPage />} />
              <Route path="/calendar" element={<CalendarPage />} />
              <Route path="/guests" element={<GuestsPage />} />
              <Route path="/delivery" element={<DeliveryPage />} />
              <Route
                path="/inventory"
                element={
                  <Gate feature="inventory">
                    <InventoryPage />
                  </Gate>
                }
              />
              <Route path="/staff" element={<StaffPage />} />
              <Route
                path="/revenue"
                element={
                  <Gate feature="analytics">
                    <RevenuePage />
                  </Gate>
                }
              />
              <Route
                path="/loyalty"
                element={
                  <Gate feature="loyalty">
                    <LoyaltyPage />
                  </Gate>
                }
              />
              <Route
                path="/marketing"
                element={
                  <Gate feature="whatsapp">
                    <MarketingPage />
                  </Gate>
                }
              />
              <Route
                path="/social"
                element={
                  <Gate feature="socialPlanner">
                    <SocialPage />
                  </Gate>
                }
              />
              <Route path="/qr-menu" element={<QrMenuPage />} />
              <Route
                path="/locations"
                element={
                  <Gate feature="multiLocation">
                    <LocationsPage />
                  </Gate>
                }
              />
              <Route path="/plan" element={<PlanPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
        </BrowserRouter>
      )}
    </QueryClientProvider>
  </StrictMode>,
);
