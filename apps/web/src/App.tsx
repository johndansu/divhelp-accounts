import { lazy, Suspense, useCallback, type ReactNode } from 'react';
import {
  createBrowserRouter,
  Navigate,
  Outlet,
  RouterProvider,
  useNavigate,
  type RouteObject,
} from 'react-router';
import { ChangePasswordPage } from './pages/ChangePasswordPage.js';
import { ClassViewPage } from './pages/ClassViewPage.js';
import { DebtorsPage } from './pages/DebtorsPage.js';
import { AccountPage, BankBalances } from './pages/money/BankBalances.js';
import { MoneyList } from './pages/money/MoneyLists.js';
import { MoneyOverview } from './pages/money/MoneyOverview.js';
import { NotAllowed, NotFound, Placeholder } from './pages/Placeholder.js';
import { LoansPage } from './pages/salaries/LoansPage.js';
import { PayrollPage } from './pages/salaries/PayrollPage.js';
import { StaffPage } from './pages/salaries/StaffPage.js';
import { SetupPage } from './pages/SetupPage.js';
import { DiscountTypesPage } from './pages/setup/DiscountTypesPage.js';
import { FeesSetupPage } from './pages/setup/FeesSetupPage.js';
import { PaySetupPage } from './pages/setup/PaySetupPage.js';
import { StartTermPage } from './pages/setup/StartTermPage.js';
import { TermsSetupPage } from './pages/setup/TermsSetupPage.js';
import { AssetCategoriesSetupPage } from './pages/setup/AssetCategoriesSetupPage.js';
import { StockItemsSetupPage } from './pages/setup/StockItemsSetupPage.js';
import { AssetPage } from './pages/stock/AssetPage.js';
import { AssetsPage } from './pages/stock/AssetsPage.js';
import { StockCountPage } from './pages/stock/StockCountPage.js';
import { StockPage } from './pages/stock/StockPage.js';
import { StudentAccountPage } from './pages/StudentAccountPage.js';
import { StudentFormPage } from './pages/StudentFormPage.js';
import { StudentsHome } from './pages/StudentsHome.js';
import { SyncStatusPage } from './pages/SyncStatusPage.js';
import {
  BrokenScreen,
  LockScreen,
  NoConnectionScreen,
  OtherTabScreen,
  SetPinScreen,
  SignInScreen,
  StartingScreen,
  UnlockScreen,
} from './session/gates.js';
import { SessionProvider, useIdleLock, useSession } from './session/session.js';
import { OfficeLayout, ProprietorLayout } from './shell/layouts.js';
import { SCREENS, SETUP_PAGES, type Screen } from './shell/screens.js';
import { MessagesProvider, Skeleton } from './ui/index.js';

/** Signed in, unlocked or not: the layout for the person's role, the lock over it when locked. */
function Shell() {
  const session = useSession();
  const navigate = useNavigate();
  const { person, locked } = session;
  const onIdle = useCallback(() => session.lock(), [session]);
  useIdleLock(person !== null && locked === null, onIdle);
  if (person === null) return <StartingScreen />;

  const page = <Outlet />;
  return (
    <>
      {/* The page stays underneath while locked, so nothing typed is lost (docs/04). */}
      <div inert={locked !== null} aria-hidden={locked !== null || undefined}>
        {person.role === 'proprietor' ? (
          <ProprietorLayout>{page}</ProprietorLayout>
        ) : (
          <OfficeLayout person={person}>{page}</OfficeLayout>
        )}
      </div>
      {locked !== null && <LockScreen onOtherPerson={() => void navigate('/')} />}
    </>
  );
}

/** What shows before the shell: docs/04 S1, S3, S4 and the screens around them. */
function Gate() {
  const { gate } = useSession();
  switch (gate.kind) {
    case 'starting':
      return <StartingScreen />;
    case 'sign_in':
      return <SignInScreen />;
    case 'no_connection':
      return <NoConnectionScreen officePc={gate.officePc} />;
    case 'other_tab':
      return <OtherTabScreen />;
    case 'broken':
      return <BrokenScreen message={gate.message} />;
    case 'set_pin':
      return <SetPinScreen />;
    case 'unlock':
      return <UnlockScreen people={gate.people} />;
    case 'ready':
      return <Shell />;
  }
}

function Root() {
  return (
    <SessionProvider>
      <MessagesProvider>
        <Gate />
      </MessagesProvider>
    </SessionProvider>
  );
}

/** The screen at this address for the person's role, or where they belong instead. */
function ScreenFor({ path }: { path: string }) {
  const { person } = useSession();
  if (person === null) return null;
  const screen = SCREENS.find((item) => item.path === path && item.roles.includes(person.role));
  if (screen === undefined) {
    if (person.role === 'proprietor') return <Navigate to="/overview" replace />;
    if (path === '/overview' || path === '/search') return <Navigate to="/" replace />;
    return <NotAllowed what="This screen is for another role." />;
  }
  return <Built screen={screen} />;
}

function Built({ screen }: { screen: Screen }) {
  if (screen.path === '/setup') return <SetupPage />;
  if (screen.path === '/sync') return <SyncStatusPage />;
  if (screen.path === '/') return <StudentsHome />;
  if (screen.path === '/students/new') return <StudentFormPage mode="add" />;
  if (screen.path === '/students/:id') return <StudentAccountPage paying={false} />;
  if (screen.path === '/students/:id/pay') return <StudentAccountPage paying />;
  if (screen.path === '/students/:id/edit') return <StudentFormPage mode="edit" />;
  if (screen.path === '/classes/:id') return <ClassViewPage />;
  if (screen.path === '/debtors') return <DebtorsPage />;
  if (screen.path === '/money') return <MoneyOverview />;
  if (screen.path === '/money/expenses') return <MoneyList kind="expense" />;
  if (screen.path === '/money/income') return <MoneyList kind="income" />;
  if (screen.path === '/money/transfers') return <MoneyList kind="transfer" />;
  if (screen.path === '/money/accounts') return <BankBalances />;
  if (screen.path === '/money/accounts/:id') return <AccountPage />;
  if (screen.path === '/salaries') return <PayrollPage />;
  if (screen.path === '/salaries/staff') return <StaffPage />;
  if (screen.path === '/salaries/loans') return <LoansPage />;
  if (screen.path === '/stock') return <StockPage />;
  if (screen.path === '/stock/count') return <StockCountPage />;
  if (screen.path === '/stock/assets') return <AssetsPage />;
  if (screen.path === '/stock/assets/:id') return <AssetPage />;
  return <Placeholder screen={screen} />;
}

const SETUP_BUILT: Record<string, () => ReactNode> = {
  '/setup/terms': () => <TermsSetupPage />,
  '/setup/fees': () => <FeesSetupPage />,
  '/setup/discounts': () => <DiscountTypesPage />,
  '/setup/pay': () => <PaySetupPage />,
  '/setup/stock-items': () => <StockItemsSetupPage />,
  '/setup/asset-categories': () => <AssetCategoriesSetupPage />,
};

function AdminOnly({ children }: { children: ReactNode }) {
  const { person } = useSession();
  if (person?.role === 'proprietor') return <Navigate to="/overview" replace />;
  if (person?.role !== 'admin') return <NotAllowed what="Only Admins can open Setup." />;
  return children;
}

const paths = [...new Set(SCREENS.map((screen) => screen.path))];

const shellRoutes: RouteObject[] = [
  ...paths.map((path) =>
    path === '/'
      ? { index: true, element: <ScreenFor path="/" /> }
      : {
          path: path.slice(1),
          element:
            path === '/setup' ? (
              <AdminOnly>
                <ScreenFor path={path} />
              </AdminOnly>
            ) : (
              <ScreenFor path={path} />
            ),
        },
  ),
  ...SETUP_PAGES.map((page) => ({
    path: page.path.slice(1),
    element: <AdminOnly>{SETUP_BUILT[page.path]?.() ?? <Placeholder screen={page} />}</AdminOnly>,
  })),
  {
    path: 'setup/terms/:id/start',
    element: (
      <AdminOnly>
        <StartTermPage />
      </AdminOnly>
    ),
  },
  { path: 'account/password', element: <ChangePasswordPage /> },
  { path: '*', element: <NotFound /> },
];

const routes: RouteObject[] = [{ path: '/', element: <Root />, children: shellRoutes }];

// Development only (prompt 06 item 7): kept out of the built app by the DEV check.
if (import.meta.env.DEV) {
  const ComponentsPage = lazy(() =>
    import('./pages/ComponentsPage.js').then((module) => ({ default: module.ComponentsPage })),
  );
  routes.unshift({
    path: '/components',
    element: (
      <Suspense fallback={<Skeleton label="Loading the components" />}>
        <ComponentsPage />
      </Suspense>
    ),
  });
}

const router = createBrowserRouter(routes);

export function App() {
  return <RouterProvider router={router} />;
}
