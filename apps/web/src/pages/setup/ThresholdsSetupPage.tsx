import { ThresholdsPage } from '../ThresholdsPage.js';
import { SetupHead } from './common.js';

/** docs/04 A11: Admins see the thresholds; only the Proprietor changes them (docs/03). */
export function ThresholdsSetupPage() {
  return (
    <ThresholdsPage
      editable={false}
      head={
        <SetupHead
          title="Approval thresholds"
          intro="Above these amounts, a discount or stock adjustment waits for the Proprietor."
        />
      }
    />
  );
}
