import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router';
import { SETUP_PAGES } from '../shell/screens.js';

/** docs/04 A11: a plain list of setup pages, Admin only. */
export function SetupPage() {
  return (
    <div className="page">
      <div className="page-head">
        <div className="stack">
          <h1>Setup</h1>
          <p>The school's settings. Changes here need a connection.</p>
        </div>
      </div>
      <ul className="link-list">
        {SETUP_PAGES.map((page) => (
          <li key={page.path}>
            <Link to={page.path}>
              <span>{page.title}</span>
              <span className="row">
                {page.built !== true && (
                  <span className="muted">
                    {page.builtBy ? `Coming in step ${page.builtBy.step}` : 'Not planned yet'}
                  </span>
                )}
                <ChevronRight className="icon" strokeWidth={1.5} aria-hidden />
              </span>
            </Link>
          </li>
        ))}
        <li>
          <Link to="/export">
            <span>Export all records</span>
            <ChevronRight className="icon" strokeWidth={1.5} aria-hidden />
          </Link>
        </li>
      </ul>
    </div>
  );
}
