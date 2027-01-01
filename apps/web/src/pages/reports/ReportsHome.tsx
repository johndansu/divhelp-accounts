import { canOpenReport, REPORTS, type ReportInfo } from '@divhelp/reports';
import { canStart } from '@divhelp/shared';
import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router';
import { useSession } from '../../session/session.js';

const GROUPS: readonly ReportInfo['group'][] = [
  'Fees',
  'Salaries',
  'Money',
  'Stock and assets',
  'Overall',
  'System',
];

/**
 * Reports (docs/04 A9 on the office PCs, B3 on the Proprietor's phone): a plain list grouped
 * by area. Each opens with a period picker, and prints, saves as PDF or exports to Excel
 * (docs/09). A report the person's role may not open is not listed.
 */
export function ReportsHome() {
  const { person } = useSession();
  if (person === null) return null;
  const mine = REPORTS.filter((report) => canOpenReport(person.role, report.id));
  return (
    <div className="page">
      <div className="page-head">
        <h1>Reports</h1>
      </div>
      <p className="muted">
        Each report opens for a term or dates you choose, and can be printed, saved as a PDF or
        exported to Excel.
      </p>
      {GROUPS.map((group) => {
        const list = mine.filter((report) => report.group === group);
        if (list.length === 0) return null;
        return (
          <section key={group} className="reports__group" aria-labelledby={`reports-${group}`}>
            <h2 id={`reports-${group}`}>{group}</h2>
            <ul className="reports__list">
              {list.map((report) => (
                <li key={report.id}>
                  <Link to={`/reports/${report.id}`} className="reports__item">
                    <span className="reports__name">{report.title}</span>
                    <span className="reports__about">{report.about}</span>
                    <ChevronRight className="icon reports__go" strokeWidth={1.5} aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {canStart(person.role, 'records.export') && (
        <section className="reports__group" aria-labelledby="reports-all-records">
          <h2 id="reports-all-records">All records</h2>
          <ul className="reports__list">
            <li>
              <Link to="/export" className="reports__item">
                <span className="reports__name">Export all records</span>
                <span className="reports__about">
                  Every record in one Excel file or a zip of CSV files, for the school's own copy or
                  the auditor. Needs internet.
                </span>
                <ChevronRight className="icon reports__go" strokeWidth={1.5} aria-hidden />
              </Link>
            </li>
          </ul>
        </section>
      )}
    </div>
  );
}
