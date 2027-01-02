import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { RouteTitle } from './components/RouteTitle';
import { UpdateBanner } from './components/UpdateBanner';
import { SiteAnnouncements } from './components/SiteAnnouncements';
import { SeasonGreeting } from './components/Season';
import { UnavailableBanner } from './components/UnavailableBanner';
import { DevelopersPage } from './features/developers/DevelopersPage';
import { AuthProvider } from './lib/auth';
import { ThemeProvider } from './lib/theme';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { CustomerLayout } from './components/layout/CustomerLayout';
import { LoginPage } from './features/auth/LoginPage';
import { SignupPage } from './features/auth/SignupPage';
import { DashboardPage } from './features/dashboard/DashboardPage';
import { MessagingOverviewPage } from './features/messaging/MessagingOverviewPage';
import { CampaignsPage } from './features/messaging/CampaignsPage';
import { MessageHistoryPage } from './features/messaging/MessageHistoryPage';
import { SendSmsPage } from './features/send-sms/SendSmsPage';
import { ContactsPage } from './features/contacts/ContactsPage';
import { ContactGroupsPage } from './features/contacts/ContactGroupsPage';
import { ComingSoonPage } from './features/ComingSoonPage';
import { WalletPage } from './features/wallet/WalletPage';
import { ServicesPage } from './features/services/ServicesPage';
import { RequestSenderIdPage } from './features/sender-ids/RequestSenderIdPage';
import { SenderIdsPage } from './features/sender-ids/SenderIdsPage';
import { TransactionsPage } from './features/transactions/TransactionsPage';
import { AddFundsPage } from './features/wallet/AddFundsPage';
import { ApiPage } from './features/api/ApiPage';
import { NotificationsPage } from './features/notifications/NotificationsPage';
import { SettingsPage } from './features/settings/SettingsPage';
import { CompleteSetupPage } from './features/auth/CompleteSetupPage';
import { VerifyEmailPage } from './features/auth/VerifyEmailPage';
import { EmailLinkPage } from './features/auth/EmailLinkPage';
import { ForgotPasswordPage } from './features/auth/ForgotPasswordPage';
import { AddFundsCompletePage } from './features/wallet/AddFundsCompletePage';
import { BatchDetailPage } from './features/messaging/BatchDetailPage';
import { BuyDataPage } from './features/data/BuyDataPage';
import { DataOrderPage } from './features/data/DataOrderPage';
import { DataOrdersPage } from './features/data/DataOrdersPage';
import { TrackOrderPage } from './features/data/TrackOrderPage';
import { StopOffersPage } from './features/offers/StopOffersPage';
import { GuestLayout } from './components/guest/GuestLayout';
import { GuestShop } from './components/guest/GuestShop';
import { BuyCheckerPage } from './features/checkers/BuyCheckerPage';
import { CheckerOrderPage } from './features/checkers/CheckerOrderPage';
import { TrackCheckerPage } from './features/checkers/TrackCheckerPage';
import { MyCheckersPage } from './features/checkers/MyCheckersPage';
import { CheckersSignedInRedirect } from './components/guest/SignedInRedirect';

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <RouteTitle />
          <SiteAnnouncements />
          <SeasonGreeting />
          <UpdateBanner />
          <UnavailableBanner />
          <Routes>
            {/* Public */}
            <Route path="/login" element={<LoginPage />} />
            <Route path="/developers" element={<DevelopersPage />} />
            <Route path="/signup" element={<SignupPage />} />
            <Route path="/complete-setup" element={<CompleteSetupPage />} />
            <Route path="/verify-email" element={<VerifyEmailPage />} />
            <Route path="/auth/link" element={<EmailLinkPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />

            {/* Data without an account */}
            <Route element={<GuestLayout />}>
              <Route path="/data" element={<GuestShop />} />
              <Route path="/data/complete" element={<DataOrderPage guest />} />
              <Route path="/data/orders/:orderId" element={<DataOrderPage guest />} />
              <Route path="/data/track" element={<TrackOrderPage />} />
              <Route path="/stop" element={<StopOffersPage />} />
              {/* Results checkers: same pages with or without an account */}
              <Route path="/checkers" element={<CheckersSignedInRedirect to="buy"><BuyCheckerPage /></CheckersSignedInRedirect>} />
              <Route path="/checkers/orders/:orderId" element={<CheckersSignedInRedirect to="order"><CheckerOrderPage /></CheckersSignedInRedirect>} />
              <Route path="/checkers/track" element={<CheckersSignedInRedirect to="mine"><TrackCheckerPage /></CheckersSignedInRedirect>} />
            </Route>

            {/* Protected */}
            <Route element={<ProtectedRoute />}>
              <Route element={<CustomerLayout />}>
                <Route path="/" element={<Navigate to="/dashboard" replace />} />
                <Route path="/dashboard" element={<DashboardPage />} />

                {/* Messaging */}
                <Route path="/messaging" element={<MessagingOverviewPage />} />
                <Route path="/messaging/sms" element={<SendSmsPage />} />
                <Route path="/messaging/bulk-sms" element={<Navigate to="/messaging/sms" replace />} />
                <Route path="/messaging/sender-ids" element={<SenderIdsPage />} />
                <Route path="/messaging/sender-ids/request" element={<RequestSenderIdPage />} />
                <Route path="/messaging/campaigns" element={<CampaignsPage />} />
                <Route path="/messaging/history" element={<MessageHistoryPage />} />
                <Route path="/messaging/history/:batchId" element={<BatchDetailPage />} />

                {/* Contacts */}
                <Route path="/contacts" element={<ContactsPage />} />
                <Route path="/contacts/groups" element={<ContactGroupsPage />} />

                {/* Services */}
                <Route path="/services" element={<ServicesPage />} />
                <Route path="/services/data" element={<BuyDataPage />} />
                <Route path="/services/data/complete" element={<DataOrderPage />} />
                <Route path="/services/data/orders" element={<DataOrdersPage />} />
                <Route path="/services/data/orders/:orderId" element={<DataOrderPage />} />
                <Route path="/services/checkers" element={<BuyCheckerPage />} />
                <Route path="/services/checkers/orders" element={<MyCheckersPage />} />
                <Route path="/services/checkers/orders/:orderId" element={<CheckerOrderPage />} />
                <Route path="/services/airtime" element={<ComingSoonPage serviceId="airtime" />} />

                {/* Other */}
                <Route path="/wallet" element={<WalletPage />} />
                <Route path="/wallet/add-funds" element={<AddFundsPage />} />
                <Route path="/wallet/add-funds/complete" element={<AddFundsCompletePage />} />
                <Route path="/transactions" element={<TransactionsPage />} />
                <Route path="/api" element={<ApiPage />} />
                <Route path="/notifications" element={<NotificationsPage />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="/settings/organisation" element={<Navigate to="/settings?tab=organisation" replace />} />
                <Route path="*" element={<Navigate to="/dashboard" replace />} />
              </Route>
            </Route>
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}