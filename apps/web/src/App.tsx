import { lazy, Suspense, useCallback, useEffect, type ComponentType, type ReactNode } from 'react';
import {
  createBrowserRouter,
  Navigate,
  Outlet,
  RouterProvider,
  useNavigate,
  type RouteObject,
} from 'react-router';
import { ChangePasswordPage } from './pages/ChangePasswordPage.js';
import { NotAllowed, NotFound, Placeholder } from './pages/Placeholder.js';
import {
  BrokenScreen,
  LockScreen,
  NewPasswordScreen,
  NoConnectionScreen,
  OtherTabScreen,
  SetPinScreen,
  CodeScreen,
  SignInScreen,
  StartingScreen,
  UnlockScreen,
} from './session/gates.js';
import { SessionProvider, useIdleLock, useSession } from './session/session.js';
import { OfficeLayout, ProprietorLayout } from './shell/layouts.js';
import { SCREENS, SETUP_PAGES, type Screen } from './shell/screens.js';
import { MessagesProvider, Skeleton } from './ui/index.js';

/**
 * Every page loads on its own when first opened, so the Proprietor's phone never downloads
 * the office screens or the PC's database code (prompt 13: under 200 KB on a weak connection).
 */
function page<M, K extends keyof M>(load: () => Promise<M>, name: K, office = true) {
  if (office) OFFICE_PAGES.push(load);
  return lazy(async () => ({ default: (await load())[name] as ComponentType<any> })); // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Every office page's loader, so an office PC can fetch them all while it is online. */
const OFFICE_PAGES: (() => Promise<unknown>)[] = [];

/**
 * An office PC must open any screen with the cable out (CLAUDE.md rule 11), including ones
 * not opened yet today. The service worker keeps every file once it is installed; this
 * covers the first visit before that, by loading every office page as soon as the shell is
 * up. The Proprietor's phone never loads them.
 */
function useOfficePagesReady(role: string | undefined) {
  useEffect(() => {
    if (role === undefined || role === 'proprietor') return;
    for (const load of OFFICE_PAGES) void load().catch(() => undefined);
  }, [role]);
}

const StudentsHome = page(() => import('./pages/StudentsHome.js'), 'StudentsHome');
const StudentFormPage = page(() => import('./pages/StudentFormPage.js'), 'StudentFormPage');
const StudentsFromSheetPage = page(
  () => import('./pages/StudentsFromSheetPage.js'),
  'StudentsFromSheetPage',
);
const SignUpManyPage = page(() => import('./pages/SignUpManyPage.js'), 'SignUpManyPage');
const ParentDetailsPage = page(() => import('./pages/ParentDetailsPage.js'), 'ParentDetailsPage');
const StudentAccountPage = page(
  () => import('./pages/StudentAccountPage.js'),
  'StudentAccountPage',
);
const ClassViewPage = page(() => import('./pages/ClassViewPage.js'), 'ClassViewPage');
const DebtorsPage = page(() => import('./pages/DebtorsPage.js'), 'DebtorsPage');
// Reports open on the Proprietor's phone too, so they are not office-only pages.
const ReportsHome = page(() => import('./pages/reports/ReportsHome.js'), 'ReportsHome', false);
const ReportPage = page(() => import('./pages/reports/ReportPage.js'), 'ReportPage', false);
const MoneyOverview = page(() => import('./pages/money/MoneyOverview.js'), 'MoneyOverview');
const MoneyList = page(() => import('./pages/money/MoneyLists.js'), 'MoneyList');
const BankBalances = page(() => import('./pages/money/BankBalances.js'), 'BankBalances');
const AccountPage = page(() => import('./pages/money/BankBalances.js'), 'AccountPage');
const PayrollPage = page(() => import('./pages/salaries/PayrollPage.js'), 'PayrollPage');
const StaffPage = page(() => import('./pages/salaries/StaffPage.js'), 'StaffPage');
const LoansPage = page(() => import('./pages/salaries/LoansPage.js'), 'LoansPage');
const StockPage = page(() => import('./pages/stock/StockPage.js'), 'StockPage');
const StockCountPage = page(() => import('./pages/stock/StockCountPage.js'), 'StockCountPage');
const AssetsPage = page(() => import('./pages/stock/AssetsPage.js'), 'AssetsPage');
const AssetPage = page(() => import('./pages/stock/AssetPage.js'), 'AssetPage');
const SyncStatusPage = page(() => import('./pages/SyncStatusPage.js'), 'SyncStatusPage');
const SetupPage = page(() => import('./pages/SetupPage.js'), 'SetupPage');
// Kept on office PCs like the other pages, so it opens offline and says it needs internet.
const ExportRecordsPage = page(() => import('./pages/ExportRecordsPage.js'), 'ExportRecordsPage');
const TermsSetupPage = page(() => import('./pages/setup/TermsSetupPage.js'), 'TermsSetupPage');
const FeesSetupPage = page(() => import('./pages/setup/FeesSetupPage.js'), 'FeesSetupPage');
const DiscountTypesPage = page(
  () => import('./pages/setup/DiscountTypesPage.js'),
  'DiscountTypesPage',
);
const PaySetupPage = page(() => import('./pages/setup/PaySetupPage.js'), 'PaySetupPage');
const StartTermPage = page(() => import('./pages/setup/StartTermPage.js'), 'StartTermPage');
const StockItemsSetupPage = page(
  () => import('./pages/setup/StockItemsSetupPage.js'),
  'StockItemsSetupPage',
);
const AssetCategoriesSetupPage = page(
  () => import('./pages/setup/AssetCategoriesSetupPage.js'),
  'AssetCategoriesSetupPage',
);
const PeopleSetupPage = page(() => import('./pages/setup/PeopleSetupPage.js'), 'PeopleSetupPage');
const ThresholdsSetupPage = page(
  () => import('./pages/setup/ThresholdsSetupPage.js'),
  'ThresholdsSetupPage',
);
const SchoolSetupPage = page(() => import('./pages/setup/SchoolSetupPage.js'), 'SchoolSetupPage');
const MoneyAccountsSetupPage = page(
  () => import('./pages/setup/MoneyAccountsSetupPage.js'),
  'MoneyAccountsSetupPage',
);
const CategoriesSetupPage = page(
  () => import('./pages/setup/CategoriesSetupPage.js'),
  'CategoriesSetupPage',
);
const ClassesSetupPage = page(
  () => import('./pages/setup/ClassesSetupPage.js'),
  'ClassesSetupPage',
);
const ImportSetupPage = page(() => import('./pages/setup/ImportSetupPage.js'), 'ImportSetupPage');
const ApprovalsPage = page(() => import('./pages/ApprovalsPage.js'), 'ApprovalsPage');
const OverviewPage = page(
  () => import('./pages/proprietor/OverviewPage.js'),
  'OverviewPage',
  false,
);
const ClassPage = page(() => import('./pages/proprietor/DrillPages.js'), 'ClassPage', false);
const FigurePage = page(() => import('./pages/proprietor/DrillPages.js'), 'FigurePage', false);
const SearchPage = page(() => import('./pages/proprietor/SearchPages.js'), 'SearchPage', false);
const StudentPage = page(() => import('./pages/proprietor/SearchPages.js'), 'StudentPage', false);
const ImportConfirmScreen = page(
  () => import('./pages/proprietor/ImportConfirmScreen.js'),
  'ImportConfirmScreen',
  false,
);
const ProprietorThresholds = page(
  () => import('./pages/proprietor/ThresholdsScreen.js'),
  'ProprietorThresholds',
  false,
);

/** Signed in, unlocked or not: the layout for the person's role, the lock over it when locked. */
function Shell() {
  const session = useSession();
  const navigate = useNavigate();
  const { person, locked } = session;
  const onIdle = useCallback(() => session.lock(), [session]);
  useIdleLock(person !== null && locked === null, onIdle);
  useOfficePagesReady(person?.role);
  if (person === null) return <StartingScreen />;

  const content = (
    <Suspense fallback={<Skeleton label="Loading the page" lines={5} />}>
      <Outlet />
    </Suspense>
  );
  return (
    <>
      {/* The page stays underneath while locked, so nothing typed is lost (docs/04). */}
      <div inert={locked !== null} aria-hidden={locked !== null || undefined}>
        {person.role === 'proprietor' ? (
          <ProprietorLayout>{content}</ProprietorLayout>
        ) : (
          <OfficeLayout person={person}>{content}</OfficeLayout>
        )}
      </div>
      {locked !== null && <LockScreen onOtherPerson={() => void navigate('/')} />}
    </>
  );
}

/** What shows before the shell: docs/04 S1 to S4 and the screens around them. */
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
    case 'new_password':
      return <NewPasswordScreen />;
    case 'code':
      return <CodeScreen setup={gate.setup} />;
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
  if (screen.path === '/export') return <ExportRecordsPage />;
  if (screen.path === '/sync') return <SyncStatusPage />;
  if (screen.path === '/') return <StudentsHome />;
  if (screen.path === '/students/new') return <StudentFormPage mode="add" />;
  if (screen.path === '/students/from-sheet') return <StudentsFromSheetPage />;
  if (screen.path === '/students/optional-items') return <SignUpManyPage />;
  if (screen.path === '/students/parents') return <ParentDetailsPage />;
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
  if (screen.path === '/approvals') return <ApprovalsPage />;
  if (screen.path === '/overview') return <OverviewPage />;
  if (screen.path === '/overview/classes/:id') return <ClassPage />;
  if (screen.path === '/overview/figures/:figure') return <FigurePage />;
  if (screen.path === '/search') return <SearchPage />;
  if (screen.path === '/search/:id') return <StudentPage />;
  if (screen.path === '/approvals/thresholds') return <ProprietorThresholds />;
  if (screen.path === '/approvals/import') return <ImportConfirmScreen />;
  if (screen.path === '/reports') return <ReportsHome />;
  if (screen.path === '/reports/:id') return <ReportPage />;
  if (screen.path === '/miscellaneous') return <ReportPage reportId="miscellaneous" />;
  return <Placeholder screen={screen} />;
}

const SETUP_BUILT: Record<string, () => ReactNode> = {
  '/setup/school': () => <SchoolSetupPage />,
  '/setup/terms': () => <TermsSetupPage />,
  '/setup/classes': () => <ClassesSetupPage />,
  '/setup/categories': () => <CategoriesSetupPage />,
  '/setup/fees': () => <FeesSetupPage />,
  '/setup/discounts': () => <DiscountTypesPage />,
  '/setup/money-accounts': () => <MoneyAccountsSetupPage />,
  '/setup/pay': () => <PaySetupPage />,
  '/setup/stock-items': () => <StockItemsSetupPage />,
  '/setup/asset-categories': () => <AssetCategoriesSetupPage />,
  '/setup/people': () => <PeopleSetupPage />,
  '/setup/thresholds': () => <ThresholdsSetupPage />,
  '/setup/import': () => <ImportSetupPage />,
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
