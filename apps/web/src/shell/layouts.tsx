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
  Users,
  Wallet,
  WalletCards,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { useSession, type Person } from '../session/session.js';
import { syncWords } from '../session/sync-words.js';
import { Button, ConfirmDialog, MessageArea, StatusBadge } from '../ui/index.js';
import { useApprovalsCount, useSyncStatus } from './hooks.js';
import { SECTIONS } from './screens.js';

const ROLE_NAMES = { accountant: 'Accountant', admin: 'Admin', proprietor: 'Proprietor' } as const;

const SECTION_ICONS: Record<string, LucideIcon> = {
  '/': Users,
  '/debtors': WalletCards,
  '/money': Wallet,
  '/salaries': FileText,
  '/stock': Boxes,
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

/** "/" jumps to the search box from anywhere, unless the person is typing (docs/04). */
function useSlashToSearch(target: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      const active = document.activeElement;
      const typing =
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement ||
        (active instanceof HTMLElement && active.isContentEditable);
      if (typing || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      target.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target]);
}

function SearchBox() {
  const ref = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [text, setText] = useState(params.get('q') ?? '');
  useSlashToSearch(ref);

  function submit(event: FormEvent) {
    event.preventDefault();
    const q = text.trim();
    void navigate(q === '' ? '/' : `/?q=${encodeURIComponent(q)}`);
  }

  return (
    <form className="search" role="search" onSubmit={submit}>
      <label className="visually-hidden" htmlFor="student-search">
        Search students by name or admission number
      </label>
      <Search className="icon" strokeWidth={1.5} aria-hidden />
      <input
        ref={ref}
        id="student-search"
        type="search"
        placeholder="Search students by name or admission number"
        value={text}
        onChange={(event) => setText(event.target.value)}
        autoComplete="off"
      />
      <kbd aria-hidden>/</kbd>
    </form>
  );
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

function ApprovalsLink() {
  const count = useApprovalsCount();
  const { pathname } = useLocation();
  const waiting = count !== null && count > 0;
  return (
    <Link
      to="/approvals"
      className="approvals-link"
      aria-current={pathname === '/approvals' ? 'page' : undefined}
      aria-label={waiting ? `Approvals, ${count} waiting` : 'Approvals'}
    >
      <ClipboardCheck className="icon" strokeWidth={1.5} aria-hidden />
      Approvals
      {waiting && <StatusBadge status="count">{count}</StatusBadge>}
    </Link>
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
      {session.local !== null && <p>Work waiting to sync stays on this PC and is still sent.</p>}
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
        <span className="sidebar__mark" aria-hidden>
          D
        </span>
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
        <MessageArea />
        <main id="content" className="content" tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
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
        <span className="phone__school">Divhelp Accounts</span>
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
              aria-label={waiting ? `${tab.label}, ${count} waiting` : undefined}
            >
              <tab.icon className="icon" strokeWidth={1.5} aria-hidden />
              {tab.label}
              {waiting && <StatusBadge status="count">{count}</StatusBadge>}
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
