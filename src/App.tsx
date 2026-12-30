import React, { Suspense, lazy, useEffect, useState } from 'react';
import { AppDataProvider, useAppData } from './app/AppDataContext';
import { I18nProvider, useI18n } from './i18n/I18nContext';
import { WorkspaceLayout } from './layouts/WorkspaceLayout';
import type { PageRoute } from './types';

const LandingPage = lazy(() =>
  import('./pages/LandingPage').then((m) => ({ default: m.LandingPage }))
);
const DashboardPage = lazy(() =>
  import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage }))
);
const ProductsPage = lazy(() =>
  import('./modules/products/ProductsPage').then((m) => ({ default: m.ProductsPage }))
);
const BatchesPage = lazy(() =>
  import('./modules/batches/BatchesPage').then((m) => ({ default: m.BatchesPage }))
);
const NutritionCalculatorPage = lazy(() =>
  import('./modules/nutrition/NutritionCalculatorPage').then((m) => ({
    default: m.NutritionCalculatorPage,
  }))
);
const QualityPage = lazy(() =>
  import('./modules/quality/QualityPage').then((m) => ({ default: m.QualityPage }))
);
const StoragePage = lazy(() =>
  import('./modules/storage/StoragePage').then((m) => ({ default: m.StoragePage }))
);
const AssistantPage = lazy(() =>
  import('./modules/assistant/AssistantPage').then((m) => ({ default: m.AssistantPage }))
);
const ManufacturingPage = lazy(() =>
  import('./pages/ManufacturingPage').then((m) => ({ default: m.ManufacturingPage }))
);
const ReportsPage = lazy(() =>
  import('./modules/reports/ReportsPage').then((m) => ({ default: m.ReportsPage }))
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);

const VALID_ROUTES: PageRoute[] = [
  'home',
  'dashboard',
  'products',
  'batches',
  'nutrition',
  'quality',
  'storage',
  'assistant',
  'manufacturing',
  'reports',
  'settings',
];

function getInitialRoute(): PageRoute {
  if (typeof window === 'undefined') return 'home';
  const hash = window.location.hash.replace(/^#\/?/, '') as PageRoute;
  if (VALID_ROUTES.includes(hash)) {
    return hash;
  }
  return 'home';
}

const PageSkeleton: React.FC = () => {
  const { t } = useI18n();
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
      {t('جاري تحميل الوحدة...', 'Loading module...')}
    </div>
  );
};

const AppShell: React.FC = () => {
  const { db } = useAppData();
  const [route, setRoute] = useState<PageRoute>(getInitialRoute);

  const navigate = (nextRoute: PageRoute) => {
    setRoute(nextRoute);
    if (typeof window !== 'undefined') {
      window.location.hash = nextRoute === 'home' ? '' : `#/${nextRoute}`;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  useEffect(() => {
    const onHashChange = () => {
      setRoute(getInitialRoute());
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  return (
    <I18nProvider language={db.settings.language}>
      {route === 'home' ? (
        <Suspense fallback={<PageSkeleton />}>
          <LandingPage onNavigate={navigate} />
        </Suspense>
      ) : (
        <WorkspaceLayout activeRoute={route} onNavigate={navigate}>
          <Suspense fallback={<PageSkeleton />}>
            {route === 'dashboard' && <DashboardPage onNavigate={navigate} />}
            {route === 'products' && <ProductsPage />}
            {route === 'batches' && <BatchesPage />}
            {route === 'nutrition' && <NutritionCalculatorPage />}
            {route === 'quality' && <QualityPage />}
            {route === 'storage' && <StoragePage />}
            {route === 'assistant' && <AssistantPage onNavigate={navigate} />}
            {route === 'manufacturing' && <ManufacturingPage />}
            {route === 'reports' && <ReportsPage />}
            {route === 'settings' && <SettingsPage />}
          </Suspense>
        </WorkspaceLayout>
      )}
    </I18nProvider>
  );
};

export default function App() {
  return (
    <AppDataProvider>
      <AppShell />
    </AppDataProvider>
  );
}
