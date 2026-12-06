import { ThresholdsPage } from '../ThresholdsPage.js';
import { BackHead } from './common.js';

/** docs/03 Thresholds: the Proprietor changes them from his phone (John, 6 Dec 2026). */
export function ProprietorThresholds() {
  return (
    <ThresholdsPage
      editable
      head={
        <BackHead to="/approvals" back="Approvals" title="Approval thresholds">
          <p className="muted">Above these amounts, a request comes to you to approve.</p>
        </BackHead>
      }
    />
  );
}
