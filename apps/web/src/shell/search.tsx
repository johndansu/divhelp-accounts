import { formatBalance, kobo } from '@divhelp/shared';
import { Search } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useLocation, useNavigate } from 'react-router';
import { searchStudents, type StudentHit } from '../local/students.js';
import { useSession } from '../session/session.js';
import { StatusBadge } from '../ui/index.js';

// docs/04 A1: one search box, at the top of every screen. Results appear as you type; the
// arrow keys move through them and Enter opens one. On Home they fill the page; elsewhere
// they drop down under the box.

interface SearchState {
  readonly text: string;
  readonly hits: readonly StudentHit[];
  /** True once the hits are for the text in the box. */
  readonly settled: boolean;
  readonly active: number;
  /** False on a device with no copy of the records (not an office PC). */
  readonly available: boolean;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  setText(text: string): void;
  setActive(index: number): void;
  open(hit: StudentHit): void;
}

const SearchContext = createContext<SearchState | null>(null);

export function useStudentSearch(): SearchState {
  const search = useContext(SearchContext);
  if (search === null) throw new Error('useStudentSearch needs a SearchProvider.');
  return search;
}

export function SearchProvider({ children }: { children: ReactNode }) {
  const { local } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [hits, setHits] = useState<readonly StudentHit[]>([]);
  const [settledFor, setSettledFor] = useState('');
  const [active, setActive] = useState(0);
  const asked = useRef(0);

  useEffect(() => {
    const ask = ++asked.current;
    if (local === null || text.trim() === '') {
      setHits([]);
      setSettledFor(text);
      return;
    }
    void searchStudents(local.db, text).then(
      (found) => {
        // Only the answer to the latest keystroke counts.
        if (ask !== asked.current) return;
        setHits(found);
        setActive(0);
        setSettledFor(text);
      },
      () => {
        if (ask === asked.current) setSettledFor(text);
      },
    );
  }, [local, text]);

  // Back to search after a payment (docs/04 A3): the box is empty and has the cursor.
  useEffect(() => {
    const state = location.state as { focusSearch?: boolean } | null;
    if (state?.focusSearch) {
      setText('');
      inputRef.current?.focus();
    }
  }, [location.key, location.state]);

  const open = useCallback(
    (hit: StudentHit) => {
      setText('');
      void navigate(`/students/${hit.id}`, { state: { fromSearch: true } });
    },
    [navigate],
  );

  const value = useMemo<SearchState>(
    () => ({
      text,
      hits,
      settled: settledFor === text,
      active,
      available: local !== null,
      inputRef,
      setText,
      setActive,
      open,
    }),
    [text, hits, settledFor, active, local, open],
  );
  return <SearchContext.Provider value={value}>{children}</SearchContext.Provider>;
}

const LIST_ID = 'student-results';
const optionId = (hit: StudentHit) => `student-hit-${hit.id}`;

/** "/" jumps to the search box from anywhere, unless the person is typing (docs/04). */
function useSlashToSearch(target: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      const active = document.activeElement;
      // Already in the empty box (Home starts there): "/" is the shortcut, not a character.
      // No admission number starts with one.
      if (target.current !== null && active === target.current && target.current.value === '') {
        event.preventDefault();
        return;
      }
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

export function SearchBox() {
  const search = useStudentSearch();
  const { pathname } = useLocation();
  const [focused, setFocused] = useState(false);
  useSlashToSearch(search.inputRef);
  const showing = search.text.trim() !== '';
  const dropdown = showing && focused && pathname !== '/';
  const current = search.hits[search.active];

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (search.hits.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      search.setActive((search.active + step + search.hits.length) % search.hits.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (current !== undefined) search.open(current);
    } else if (event.key === 'Escape' && search.text !== '') {
      event.preventDefault();
      search.setText('');
    }
  }

  return (
    <div
      className="search"
      role="search"
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <label className="visually-hidden" htmlFor="student-search">
        Search students by name or admission number
      </label>
      <Search className="icon" strokeWidth={1.5} aria-hidden />
      <input
        ref={search.inputRef}
        id="student-search"
        type="search"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showing && (dropdown || pathname === '/')}
        aria-controls={LIST_ID}
        aria-activedescendant={showing && current ? optionId(current) : undefined}
        placeholder="Search students by name or admission number"
        value={search.text}
        onChange={(event) => search.setText(event.target.value)}
        onKeyDown={onKeyDown}
        autoComplete="off"
        spellCheck={false}
      />
      <kbd aria-hidden>/</kbd>
      {dropdown && (
        <div className="search__dropdown">
          <SearchResults />
        </div>
      )}
    </div>
  );
}

function balanceBadge(hit: StudentHit) {
  const words = formatBalance(kobo(hit.balanceKobo));
  const status = hit.balanceKobo > 0n ? 'owing' : hit.balanceKobo < 0n ? 'credit' : 'paid';
  return <StatusBadge status={status}>{words}</StatusBadge>;
}

/** The results list. Its options are chosen with the arrow keys from the box, or clicked. */
export function SearchResults() {
  const search = useStudentSearch();
  const typed = search.text.trim();
  if (typed === '') return null;
  if (!search.available) {
    return (
      <p className="search__note" id={LIST_ID}>
        Student accounts open on the registered office PCs.
      </p>
    );
  }
  if (search.settled && search.hits.length === 0) {
    return (
      <p className="search__note" id={LIST_ID} role="status">
        No student matches “{typed}”. Check the spelling, or try the admission number.
      </p>
    );
  }
  return (
    <ul className="results" id={LIST_ID} role="listbox" aria-label="Students found">
      {search.hits.map((hit, index) => (
        <li
          key={hit.id}
          id={optionId(hit)}
          role="option"
          aria-selected={index === search.active}
          className="results__item"
          // The box keeps the cursor: a click chooses without moving focus first.
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => search.setActive(index)}
          onClick={() => search.open(hit)}
        >
          <span className="results__name">{hit.name}</span>
          <span className="results__meta">
            <span className="code">{hit.admissionNo}</span>
            {hit.className && <span>{hit.className}</span>}
            {hit.status !== 'active' && <StatusBadge status="reversed">Left school</StatusBadge>}
          </span>
          <span className="results__balance">{balanceBadge(hit)}</span>
        </li>
      ))}
    </ul>
  );
}
