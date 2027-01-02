import { CheckersPage } from './features/checkers/CheckersPage';
import { MonitoringPage } from './features/monitoring/MonitoringPage';
import { AlertsPage } from './features/alerts/AlertsPage';
import { AnnouncementsPage } from './features/announcements/AnnouncementsPage';
import { PromotionsPage } from './features/promotions/PromotionsPage';
import { CustomersPage } from './features/customers/CustomersPage';
import { AdminAnnouncements } from './components/AdminAnnouncements';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { RouteTitle } from './components/RouteTitle';
import { UpdateBanner } from './components/UpdateBanner';
import { AuthProvider } from './lib/auth';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { AppLayout } from './components/layout/AppLayout';
import { LoginPage } from './features/auth/LoginPage';
import { ForgotPasswordPage } from './features/auth/ForgotPasswordPage';
import { DashboardPage } from './features/dashboard/DashboardPage';
import { ProjectsPage } from './features/projects/ProjectsPage';
import { ProjectDetailsPage } from './features/projects/ProjectDetailsPage';
import { ApiKeysPage } from './features/api-keys/ApiKeysPage';
import { SenderIdsPage } from './features/sender-ids/SenderIdsPage';
import { PricingPage } from './features/pricing/PricingPage';
import { SmsLogsPage } from './features/sms-logs/SmsLogsPage';
import { WalletsPage } from './features/wallets/WalletsPage';
import { PaymentsPage } from './features/payments/PaymentsPage';
import { ProvidersListPage } from './features/providers/ProvidersListPage';
import { ProviderDetailPage } from './features/providers/ProviderDetailPage';
import { ReportsPage } from './features/reports/ReportsPage';
import { AnnualReportPage } from './features/reports/AnnualReportPage';
import { SettingsPage } from './features/settings/SettingsPage';
import { SendSmsPage } from './features/send-sms/SendSmsPage';
import { DataBundlesPage } from './features/providers/DataBundlesPage';
import { DataOrdersPage } from './features/providers/DataOrdersPage';
import { ComplaintsPage } from './features/providers/ComplaintsPage';
import { CheckerSuppliersPage } from './features/providers/CheckerSuppliersPage';
import { AirtimeSuppliersPage } from './features/providers/AirtimeSuppliersPage';
import { RedirectKeepQuery } from './components/RedirectKeepQuery';
import { DataProvidersPage } from './features/providers/DataProvidersPage';

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <RouteTitle />
          <AdminAnnouncements />
          <UpdateBanner />
        <Routes>
          {/* Public */}
          <Route path="/login" element={<LoginPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />

          {/* Protected */}
          <Route element={<ProtectedRoute />}>
            <Route element={<AppLayout />}>
              <Route path="/" element={<Navigate to="/dashboard" replace />} />
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/projects" element={<ProjectsPage />} />
              <Route path="/projects/:id" element={<ProjectDetailsPage />} />
              <Route
                path="/projects/:id/api-keys"
                element={<ApiKeysPage />}
              />
              <Route path="/sender-ids" element={<SenderIdsPage />} />
              <Route path="/pricing" element={<PricingPage />} />
              <Route path="/sms-logs" element={<SmsLogsPage />} />
              <Route path="/wallets" element={<WalletsPage />} />
              <Route path="/payments" element={<PaymentsPage />} />
              <Route path="/providers" element={<ProvidersListPage />} />
                <Route
                  path="/providers/data/bundles"
                  element={<DataBundlesPage />}
                />
                <Route
                  path="/providers/data/orders"
                  element={<DataOrdersPage />}
                />
                <Route path="/providers/data/complaints" element={<ComplaintsPage />} />
                <Route path="/providers/data" element={<DataProvidersPage />} />
                <Route path="/providers/checkers" element={<CheckerSuppliersPage />} />
                <Route path="/providers/airtime" element={<AirtimeSuppliersPage />} />
                <Route path="/providers/data/providers" element={<RedirectKeepQuery to="/providers/data" />} />
                <Route
                  path="/providers/:providerId"
                  element={<ProviderDetailPage />}
                />
              <Route path="/checkers" element={<CheckersPage />} />
              <Route path="/reports" element={<ReportsPage />} />
              <Route path="/reports/annual" element={<AnnualReportPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/monitoring" element={<MonitoringPage />} />
              <Route path="/alerts" element={<AlertsPage />} />
              <Route path="/announcements" element={<AnnouncementsPage />} />
              <Route path="/promotions" element={<PromotionsPage />} />
              <Route path="/customers" element={<CustomersPage />} />
              <Route path="/send-sms" element={<SendSmsPage />} />
              <Route path="*" element={<Navigate to="/dashboard" replace />} />
            </Route>
          </Route>
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}