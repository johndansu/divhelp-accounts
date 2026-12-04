import { formatNaira, kobo } from '@divhelp/shared';
import { createBrowserRouter, RouterProvider } from 'react-router';

// A token and font check page only. Real screens arrive with prompt 06 onwards.
function Home() {
  return (
    <main className="page">
      <h1>Divhelp Accounts</h1>
      <p>Fees, payments, salaries, stock and assets for the school office.</p>
      <p>
        Sample receipt <span className="code">A-000123</span> for{' '}
        <span className="money">{formatNaira(kobo(125_050n))}</span>
      </p>
    </main>
  );
}

const router = createBrowserRouter([{ path: '/', element: <Home /> }]);

export function App() {
  return <RouterProvider router={router} />;
}
