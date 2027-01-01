import {
  BarChart3,
  Boxes,
  ClipboardCheck,
  FileText,
  Home,
  KeyRound,
  LogOut,
  Menu,
  Search,
  Settings,
  Shapes,
  Users,
  Wallet,
  WalletCards,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { useSession, type Person } from '../session/session.js';
import { syncWords } from '../session/sync-words.js';
import { Button, ConfirmDialog, MessageArea, StatusBadge, Toast } from '../ui/index.js';
import { useApprovalsCount, useClockDifference, useSyncStatus } from './hooks.js';
import { SchoolMark } from './SchoolMark.js';
import { SECTIONS } from './screens.js';
import { SearchBox, SearchProvider } from './search.js';

const ROLE_NAMES = { accountant: 'Accountant', admin: 'Admin', proprietor: 'Proprietor' } as const;

const SECTION_ICONS: Record<string, LucideIcon> = {
  '/': Users,
  '/debtors': WalletCards,
  '/money': Wallet,
  '/salaries': FileText,
  '/stock': Boxes,
  '/miscellaneous': Shapes,
  '/reports': BarChart3,
};

function isCurrent(pathname: string, match: readonly string[]): boolean {
  return match.some((prefix) =>
    prefix === '/' ? pathname === '/' : pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function useOnline(): boolean {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}

/** Sync status in words (docs/06 §10); opens A12. Only office PCs keep a copy to sync. */
function SyncLine() {
  const { local } = useSession();
  const { status, now } = useSyncStatus();
  const online = useOnline();
  if (local === null) {
    return online ? null : (
      <span className="sync-line sync-line--offline">Offline · nothing can be saved</span>
    );
  }
  if (status === null) return <span className="sync-line">Checking sync…</span>;
  const { text, tone } = syncWords(status, now);
  return (
    <Link to="/sync" className={`sync-line sync-line--${tone}`}>
      {text}
    </Link>
  );
}

/**
 * A PC whose clock is wrong puts the wrong date on what it saves (docs/06 §10), so this stays
 * on every screen until the clock is put right.
 */
function ClockWarning() {
  const difference = useClockDifference();
  if (difference === null) return null;
  return (
    <div className="messages" role="alert">
      <Toast
        tone="warning"
        text={`This PC's clock is ${difference}. Set the right date and time in Windows, then check the date on anything you save.`}
      />
    </div>
  );
}

function ApprovalsLink() {
  const count = useApprovalsCount();
  const { pathname } = useLocation();
  const waiting = count !== null && count > 0;
  return (
    <Link
      to="/approvals"
      className="approvals-link"
      aria-current={pathname === '/approvals' ? 'page' : undefined}
    >
      <ClipboardCheck className="icon" strokeWidth={1.5} aria-hidden />
      Approvals
      {waiting && <WaitingCount count={count} />}
    </Link>
  );
}

/**
 * The badge plus words only a screen reader hears, so the link's name starts with the words
 * on screen ("Approvals 2 waiting"), as WCAG 2.5.3 asks for voice control users.
 */
function WaitingCount({ count }: { count: number }) {
  return (
    <>
      <StatusBadge status="count">{count}</StatusBadge>
      <span className="visually-hidden"> waiting</span>
    </>
  );
}

/** Sign out asks first and says exactly what happens (docs/04 Sign out). */
function SignOutDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const session = useSession();
  const accountant = session.person?.role === 'accountant' && session.local !== null;
  return (
    <ConfirmDialog
      open={open}
      title="Sign out of this PC?"
      confirmLabel="Sign out"
      busyLabel="Signing out…"
      onClose={onClose}
      onConfirm={async () => {
        await session.signOut();
      }}
    >
      <p>
        {accountant
          ? 'Your PIN on this PC will be cleared, so you will need the internet to sign in again.'
          : 'You will need your password to sign in again.'}
      </p>
      {session.local !== null && (
        <p>
          Your work is sent first if the internet is on. Anything still waiting stays on this PC and
          is sent the next time you sign in here.
        </p>
      )}
    </ConfirmDialog>
  );
}

/** Name and role at the foot of the sidebar; opens Change password and Sign out. */
function PersonMenu({ person, onNavigate }: { person: Person; onNavigate?: () => void }) {
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    first.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        box.current?.querySelector<HTMLButtonElement>('.person__button')?.focus();
      }
    };
    const onClick = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  return (
    <div className="person" ref={box}>
      {open && (
        <div className="menu" id="person-menu">
          <Link
            ref={first}
            to="/account/password"
            onClick={() => {
              setOpen(false);
              onNavigate?.();
            }}
          >
            <KeyRound className="icon" strokeWidth={1.5} aria-hidden />
            Change password
          </Link>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              setSigningOut(true);
            }}
          >
            <LogOut className="icon" strokeWidth={1.5} aria-hidden />
            Sign out
          </button>
        </div>
      )}
      <button
        type="button"
        className="person__button"
        aria-expanded={open}
        aria-controls="person-menu"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="person__name">{person.fullName}</span>
        <span className="person__role">{ROLE_NAMES[person.role]}</span>
      </button>
      <SignOutDialog open={signingOut} onClose={() => setSigningOut(false)} />
    </div>
  );
}

function SidebarContent({ person, onNavigate }: { person: Person; onNavigate?: () => void }) {
  const { pathname } = useLocation();
  const admin = person.role === 'admin';
  return (
    <>
      <div className="sidebar__school">
        <SchoolMark />
        Divhelp Accounts
      </div>
      <nav aria-label="Sections">
        <ul className="nav">
          {SECTIONS.map((section) => {
            const Icon = SECTION_ICONS[section.path] ?? Home;
            return (
              <li key={section.path}>
                <Link
                  to={section.path}
                  aria-current={isCurrent(pathname, section.match) ? 'page' : undefined}
                  onClick={onNavigate}
                >
                  <Icon className="icon" strokeWidth={1.5} aria-hidden />
                  {section.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="sidebar__foot">
        {admin && (
          <nav aria-label="Setup">
            <ul className="nav">
              <li>
                <Link
                  to="/setup"
                  aria-current={isCurrent(pathname, ['/setup']) ? 'page' : undefined}
                  onClick={onNavigate}
                >
                  <Settings className="icon" strokeWidth={1.5} aria-hidden />
                  Setup
                </Link>
              </li>
            </ul>
          </nav>
        )}
        <PersonMenu person={person} onNavigate={onNavigate} />
      </div>
    </>
  );
}

/** On small screens and large Windows text sizes the sidebar opens as a drawer. */
function Drawer({ person }: { person: Person }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <>
      <Button
        variant="secondary"
        icon={Menu}
        className="topbar__menu"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        Menu
      </Button>
      <dialog
        ref={ref}
        className="drawer"
        aria-label="Menu"
        onCancel={(event) => {
          event.preventDefault();
          setOpen(false);
        }}
        onClick={(event) => {
          // A click on the dimmed backdrop, outside the panel, closes it.
          if (event.target === ref.current) setOpen(false);
        }}
      >
        {open && (
          <div className="sidebar">
            <Button
              variant="quiet"
              icon={X}
              className="drawer__close"
              onClick={() => setOpen(false)}
            >
              Close menu
            </Button>
            <SidebarContent person={person} onNavigate={() => setOpen(false)} />
          </div>
        )}
      </dialog>
    </>
  );
}

export function OfficeLayout({ person, children }: { person: Person; children: ReactNode }) {
  return (
    <SearchProvider>
      <div className="office">
        <a className="skip-link btn btn--primary" href="#content">
          Skip to the page
        </a>
        <aside className="sidebar" aria-label="Main menu">
          <SidebarContent person={person} />
        </aside>
        <div className="main">
          <header className="topbar">
            <Drawer person={person} />
            <SearchBox />
            <div className="topbar__right">
              <SyncLine />
              <ApprovalsLink />
            </div>
          </header>
          <ClockWarning />
          <MessageArea />
          <main id="content" className="content" tabIndex={-1}>
            {children}
          </main>
        </div>
      </div>
    </SearchProvider>
  );
}

const PHONE_TABS = [
  { path: '/overview', label: 'Overview', icon: Home },
  { path: '/approvals', label: 'Approvals', icon: ClipboardCheck },
  { path: '/reports', label: 'Reports', icon: BarChart3 },
  { path: '/search', label: 'Search', icon: Search },
] as const;

/** The Proprietor's phone layout: a bottom bar with four tabs, no Setup, no data entry. */
export function ProprietorLayout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const count = useApprovalsCount();
  const online = useOnline();
  return (
    <div className="phone">
      <a className="skip-link btn btn--primary" href="#content">
        Skip to the page
      </a>
      <header className="phone__head">
        <span className="phone__school">
          <SchoolMark />
          Divhelp Accounts
        </span>
        {!online && <StatusBadge status="warning">Offline</StatusBadge>}
      </header>
      <MessageArea />
      <main id="content" className="content" tabIndex={-1}>
        {children}
      </main>
      <nav className="tabbar" aria-label="Sections">
        {PHONE_TABS.map((tab) => {
          const waiting = tab.path === '/approvals' && count !== null && count > 0;
          return (
            <Link
              key={tab.path}
              to={tab.path}
              aria-current={pathname.startsWith(tab.path) ? 'page' : undefined}
            >
              <tab.icon className="icon" strokeWidth={1.5} aria-hidden />
              {tab.label}
              {waiting && count !== null && <WaitingCount count={count} />}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

/** Change password and Sign out, at the foot of the Proprietor's Overview (docs/04). */
export function AccountActions() {
  const [signingOut, setSigningOut] = useState(false);
  return (
    <div className="row">
      <Link to="/account/password" className="btn btn--quiet">
        <KeyRound className="icon" strokeWidth={1.5} aria-hidden />
        Change password
      </Link>
      <Button variant="quiet" icon={LogOut} onClick={() => setSigningOut(true)}>
        Sign out
      </Button>
      <SignOutDialog open={signingOut} onClose={() => setSigningOut(false)} />
    </div>
  );
}
