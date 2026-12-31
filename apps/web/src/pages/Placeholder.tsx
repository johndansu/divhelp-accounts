import { Link, useLocation, useSearchParams } from 'react-router';
import { AccountActions } from '../shell/layouts.js';
import { tabsOf, type Screen } from '../shell/screens.js';
import { EmptyState } from '../ui/index.js';

/** A screen not built yet: says which build step makes it (prompt 06, item 5). */
export function Placeholder({ screen }: { screen: Screen & { note?: string } }) {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const tabs = tabsOf(screen);
  const query = params.get('q');
  return (
    <div className="page">
      <div className="page-head">
        <h1>{screen.title}</h1>
      </div>
      {tabs.length > 0 && (
        <nav className="tabs" aria-label={`${screen.title} tabs`}>
          {tabs.map((tab) => (
            <Link
              key={tab.path}
              to={tab.path}
              aria-current={tab.path === pathname ? 'page' : undefined}
            >
              {tab.tab}
            </Link>
          ))}
        </nav>
      )}
      <EmptyState title={screen.tab ?? screen.title}>
        {screen.builtBy
          ? `This screen is built in step ${screen.builtBy.step}, ${screen.builtBy.name}. `
          : 'No build step plans this screen yet. '}
        {screen.note ? `${screen.note} ` : ''}
        {query
          ? `Searching for “${query}” comes with it.`
          : `See docs/04-screens.md, ${screen.ref}.`}
      </EmptyState>
      {screen.ref === 'B1' && <AccountActions />}
    </div>
  );
}

export function NotAllowed({ what }: { what: string }) {
  return (
    <div className="page">
      <EmptyState
        title="Not available to you"
        level={1}
        action={
          <Link to="/" className="btn btn--secondary">
            Go to Students
          </Link>
        }
      >
        {what}
      </EmptyState>
    </div>
  );
}

export function NotFound() {
  return (
    <div className="page">
      <EmptyState
        title="Page not found"
        level={1}
        action={
          <Link to="/" className="btn btn--secondary">
            Go to the start
          </Link>
        }
      >
        There is no page at this address. Use the menu to find what you need.
      </EmptyState>
    </div>
  );
}
