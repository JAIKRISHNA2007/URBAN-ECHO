import { createBrowserRouter } from 'react-router-dom';

import { FoundationPage } from './pages/FoundationPage';
import { MessagePage } from './pages/MessagePage';
import { routePaths } from './routes';

import { AdminShell } from '@/features/admin/Admin';
import { Issues, IssueDetail } from '@/features/admin/Issues';
import { Management } from '@/features/admin/Management';
import { AnalyticsRoute } from '@/features/admin/AnalyticsRoute';

export const router = createBrowserRouter([
  {
    path: routePaths.public.landing,
    element: <FoundationPage />,
  },
  {
    path: routePaths.staff.overview,
    element: <AdminShell />,
    children: [
      {
        index: true,
        element: <AnalyticsRoute />,
      },
      { path: routePaths.staff.issues, element: <Issues /> },
      { path: routePaths.staff.issueDetail, element: <IssueDetail /> },
      {
        path: routePaths.staff.map,
        element: <AnalyticsRoute map />,
      },
      { path: routePaths.admin.staff, element: <Management /> },
      { path: routePaths.admin.settings, element: <Management settings /> },
    ],
  },
  {
    path: routePaths.system.forbidden,
    element: (
      <MessagePage
        descriptionKey="errors.forbiddenBody"
        titleKey="errors.forbiddenTitle"
      />
    ),
  },
  {
    path: '*',
    element: (
      <MessagePage
        descriptionKey="errors.notFoundBody"
        titleKey="errors.notFoundTitle"
      />
    ),
  },
]);
