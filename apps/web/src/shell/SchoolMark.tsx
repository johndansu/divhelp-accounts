import { logoPath, SCHOOLS } from '@divhelp/shared';

/**
 * The app's mark: the two schools' crests, one fading into the other (John, 1 Jan 2027).
 * The name "Divhelp Accounts" always sits beside it, so the crests need no words of their
 * own. With reduced motion asked for, the first crest stays still (shell.css).
 */
export function SchoolMark() {
  return (
    <span className="school-mark" aria-hidden>
      {SCHOOLS.map((school) => (
        <img key={school.id} src={logoPath(school.logoKey)} alt="" />
      ))}
    </span>
  );
}
