import type { Role } from '@divhelp/shared';

/**
 * Every screen in docs/04-screens.md: where it lives, who may open it, and which build step
 * makes it. Until then it is a placeholder that says so (prompt 06).
 */
export interface Screen {
  readonly path: string;
  readonly title: string;
  /** The docs/04 reference, for example "A6". */
  readonly ref: string;
  /** The build prompt that makes it, or null when no step plans it yet. */
  readonly builtBy: { readonly step: string; readonly name: string } | null;
  /** Shown as a tab of its section, in this order. */
  readonly tab?: string;
  /** Who may open it. Office screens are for accountants and Admins. */
  readonly roles: readonly Role[];
  /** Built in this step: no placeholder. */
  readonly built?: boolean;
}

const OFFICE: readonly Role[] = ['accountant', 'admin'];
const ADMIN: readonly Role[] = ['admin'];
const PROPRIETOR: readonly Role[] = ['proprietor'];

const STEP = {
  '07': 'Students and recording payments',
  '08': 'Money dashboard',
  '09': 'Bills, discounts and starting a new term',
  '10': 'Debtors',
  '11': 'Salaries',
  '12': 'Stock and assets',
  '13': "Proprietor's phone dashboard",
  '14': 'Reports and exports',
  '16': 'Import from the old system',
  // After the build plan: John's requests, 9 and 10 Dec 2026.
  '17': 'Miscellaneous',
  // Before go-live (John, 31 Dec 2026).
  '18': 'School details and money accounts',
  // Open decisions answered (John, 1 Jan 2027).
  '19': 'Optional items',
} as const;

const by = (step: keyof typeof STEP) => ({ step, name: STEP[step] });

export const SCREENS: readonly Screen[] = [
  { path: '/', title: 'Students', ref: 'A1', builtBy: by('07'), roles: OFFICE, built: true },
  {
    path: '/students/new',
    title: 'Add student',
    ref: 'A1',
    builtBy: by('07'),
    roles: OFFICE,
    built: true,
  },
  {
    path: '/students/from-sheet',
    title: 'Add students from a sheet',
    ref: 'A1',
    builtBy: by('16'),
    roles: OFFICE,
    built: true,
  },
  {
    path: '/students/parents',
    title: 'Parent details',
    ref: 'A1',
    builtBy: by('19'),
    roles: OFFICE,
    built: true,
  },
  {
    path: '/students/optional-items',
    title: 'Sign up for an optional item',
    ref: 'A1',
    builtBy: by('19'),
    roles: OFFICE,
    built: true,
  },
  {
    path: '/students/:id',
    title: 'Student account',
    ref: 'A2',
    builtBy: by('07'),
    roles: OFFICE,
    built: true,
  },
  {
    path: '/students/:id/edit',
    title: 'Edit details',
    ref: 'A2',
    builtBy: by('07'),
    roles: OFFICE,
    built: true,
  },
  {
    path: '/students/:id/pay',
    title: 'Record payment',
    ref: 'A3',
    builtBy: by('07'),
    roles: OFFICE,
    built: true,
  },
  {
    path: '/classes/:id',
    title: 'Class view',
    ref: 'A4',
    builtBy: by('09'),
    roles: OFFICE,
    built: true,
  },
  {
    path: '/debtors',
    title: 'Debtors',
    ref: 'A5',
    builtBy: by('10'),
    roles: OFFICE,
    built: true,
  },
  {
    path: '/money',
    title: 'Money',
    ref: 'A6',
    builtBy: by('08'),
    tab: 'Overview',
    roles: OFFICE,
    built: true,
  },
  {
    path: '/money/expenses',
    title: 'Money',
    ref: 'A6',
    builtBy: by('08'),
    tab: 'Expenses',
    roles: OFFICE,
    built: true,
  },
  {
    path: '/money/income',
    title: 'Money',
    ref: 'A6',
    builtBy: by('08'),
    tab: 'Other income',
    roles: OFFICE,
    built: true,
  },
  {
    path: '/money/transfers',
    title: 'Money',
    ref: 'A6',
    builtBy: by('08'),
    tab: 'Transfers',
    roles: OFFICE,
    built: true,
  },
  {
    path: '/money/accounts',
    title: 'Money',
    ref: 'A6',
    builtBy: by('08'),
    tab: 'Bank balances',
    roles: OFFICE,
    built: true,
  },
  {
    path: '/money/accounts/:id',
    title: 'Money account',
    ref: 'A6',
    builtBy: by('08'),
    roles: OFFICE,
    built: true,
  },
  {
    path: '/salaries',
    title: 'Salaries',
    ref: 'A7',
    builtBy: by('11'),
    tab: 'Payroll',
    roles: OFFICE,
    built: true,
  },
  {
    path: '/salaries/staff',
    title: 'Salaries',
    ref: 'A7',
    builtBy: by('11'),
    tab: 'Staff',
    roles: OFFICE,
    built: true,
  },
  {
    path: '/salaries/loans',
    title: 'Salaries',
    ref: 'A7',
    builtBy: by('11'),
    tab: 'Loans',
    roles: OFFICE,
    built: true,
  },
  {
    path: '/stock',
    title: 'Stock & assets',
    ref: 'A8',
    builtBy: by('12'),
    tab: 'Stock',
    roles: OFFICE,
    built: true,
  },
  {
    path: '/stock/assets',
    title: 'Stock & assets',
    ref: 'A8',
    builtBy: by('12'),
    tab: 'Assets',
    roles: OFFICE,
    built: true,
  },
  {
    path: '/stock/count',
    title: 'Stock count',
    ref: 'A8',
    builtBy: by('12'),
    roles: OFFICE,
    built: true,
  },
  {
    path: '/stock/assets/:id',
    title: 'Asset',
    ref: 'A8',
    builtBy: by('12'),
    roles: OFFICE,
    built: true,
  },
  { path: '/reports', title: 'Reports', ref: 'A9', builtBy: by('14'), roles: OFFICE, built: true },
  {
    path: '/reports/:id',
    title: 'Report',
    ref: 'A9',
    builtBy: by('14'),
    roles: OFFICE,
    built: true,
  },
  {
    path: '/miscellaneous',
    title: 'Miscellaneous',
    ref: 'A13',
    builtBy: by('17'),
    roles: OFFICE,
    built: true,
  },
  {
    path: '/approvals',
    title: 'Approvals',
    ref: 'A10',
    builtBy: by('13'),
    roles: OFFICE,
    built: true,
  },
  { path: '/setup', title: 'Setup', ref: 'A11', builtBy: null, roles: ADMIN, built: true },
  // docs/14 §2 (John, 1 Jan 2027): from Setup for an Admin, from Reports for the Proprietor.
  {
    path: '/export',
    title: 'Export all records',
    ref: 'A11',
    builtBy: null,
    roles: ['admin', 'proprietor'],
    built: true,
  },
  { path: '/sync', title: 'Sync status', ref: 'A12', builtBy: null, roles: OFFICE, built: true },
  // Proprietor, phone first (docs/04 B1 to B4).
  ...(
    [
      ['/overview', 'Overview', 'B1'],
      ['/overview/classes/:id', 'Class', 'B1'],
      ['/overview/figures/:figure', 'Figure', 'B1'],
      ['/approvals', 'Approvals', 'B2'],
      ['/approvals/thresholds', 'Approval thresholds', 'B2'],
      ['/search', 'Search', 'B4'],
      ['/search/:id', 'Student', 'B4'],
    ] as const
  ).map(([path, title, ref]) => ({
    path,
    title,
    ref,
    builtBy: by('13'),
    roles: PROPRIETOR,
    built: true,
  })),
  {
    path: '/approvals/import',
    title: 'Import from the old system',
    ref: 'B2',
    builtBy: by('16'),
    roles: PROPRIETOR,
    built: true,
  },
  {
    path: '/reports',
    title: 'Reports',
    ref: 'B3',
    builtBy: by('14'),
    roles: PROPRIETOR,
    built: true,
  },
  {
    path: '/reports/:id',
    title: 'Report',
    ref: 'B3',
    builtBy: by('14'),
    roles: PROPRIETOR,
    built: true,
  },
];

/** docs/04 A11: the Setup pages, each built by the step that needs it, or not planned yet. */
export const SETUP_PAGES: readonly (Screen & { readonly note?: string })[] = [
  ['school', 'School details and letterhead', by('18')],
  ['terms', 'Sessions and terms', by('09')],
  ['classes', 'Classes and promotion order', by('16')],
  ['fees', 'Fee items and amounts per class', by('09')],
  ['discounts', 'Discount types', by('09')],
  ['money-accounts', 'Money accounts', by('18')],
  ['categories', 'Expense and income categories', by('17')],
  ['pay', 'Staff pay components, deductions and tax bands', by('11')],
  ['stock-items', 'Stock items', by('12')],
  ['asset-categories', 'Asset categories and useful lives', by('12')],
  ['people', 'Users and office PCs', null],
  ['thresholds', 'Approval thresholds', by('13')],
  ['import', 'Import from the old system', by('16')],
].map(([slug, title, builtBy]) => ({
  path: `/setup/${String(slug)}`,
  title: String(title),
  ref: 'A11',
  builtBy: builtBy as Screen['builtBy'],
  roles: ADMIN,
  built: [
    'school',
    'money-accounts',
    'terms',
    'classes',
    'categories',
    'fees',
    'discounts',
    'pay',
    'stock-items',
    'asset-categories',
    'people',
    'thresholds',
    'import',
  ].includes(String(slug)),
  ...(slug === 'thresholds'
    ? { note: 'Only the Proprietor changes these, from his phone (docs/03).' }
    : {}),
}));

/** The sections of the office sidebar, in order (docs/04 Navigation). */
export const SECTIONS = [
  { path: '/', label: 'Students', match: ['/', '/students', '/classes'] },
  { path: '/debtors', label: 'Debtors', match: ['/debtors'] },
  { path: '/money', label: 'Money', match: ['/money'] },
  { path: '/salaries', label: 'Salaries', match: ['/salaries'] },
  { path: '/stock', label: 'Stock & assets', match: ['/stock'] },
  { path: '/miscellaneous', label: 'Miscellaneous', match: ['/miscellaneous'] },
  { path: '/reports', label: 'Reports', match: ['/reports'] },
] as const;

/** The tabs of a section, for a screen that has them. */
export function tabsOf(screen: Screen): readonly Screen[] {
  if (screen.tab === undefined) return [];
  return SCREENS.filter((other) => other.title === screen.title && other.tab !== undefined);
}
