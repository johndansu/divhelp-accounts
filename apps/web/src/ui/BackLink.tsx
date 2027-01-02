import { ChevronLeft } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router';

/**
 * The way back, at the top of a screen (John, 2 Jan 2027: every screen that is not in the
 * menu has one). With `followHistory` it goes back to wherever the person came from (a
 * class, Debtors, the search) and says "Back"; opened directly, it goes to `to` and names it.
 */
export function BackLink({
  to,
  label,
  followHistory = false,
}: {
  to: string;
  label: string;
  followHistory?: boolean;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const canGoBack = followHistory && location.key !== 'default';
  return (
    <Link
      to={to}
      className="row muted back-link"
      onClick={(event) => {
        if (!canGoBack) return;
        event.preventDefault();
        void navigate(-1);
      }}
    >
      <ChevronLeft className="icon" strokeWidth={1.5} aria-hidden />
      {canGoBack ? 'Back' : label}
    </Link>
  );
}
