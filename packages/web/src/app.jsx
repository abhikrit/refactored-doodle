import React from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { ProductProvider, useProduct } from './lib/store.jsx';
import { StorefrontShell } from './ui/nop/shells.jsx';
import { Alert, Spinner } from './ui/nop/kit.jsx';

import {
  Home, ProductList, ProductDetails, ProducerPage, TopicPage, TagPage, ComparePage,
  ServicesAreaPage,
} from './surfaces/storefront/catalog.jsx';
import { Cart, Checkout, OrderCompleted } from './surfaces/storefront/checkout.jsx';
import {
  ApplyToSell, AccountSellerApplication, AccountSellerTerms,
} from './surfaces/storefront/seller-apply.jsx';
import {
  AccountSellerVerification, AccountPayoutAccounts,
} from './surfaces/storefront/seller-verification.jsx';
import {
  AccountSellerStaff, AccountSellerLocations, AccountSellerVacation, AccountSellerAppeal, VendorPage,
  AccountSellerCoverage,
} from './surfaces/storefront/seller-portal.jsx';
import { AccountSellerOrders } from './surfaces/storefront/seller-orders.jsx';
import { AccountQuoteRequests, AccountSellerQuotes } from './surfaces/storefront/b2b-rfq.jsx';
import { AccountContracts, AccountProformas } from './surfaces/storefront/b2b-contracts.jsx';
import {
  AccountDocuments, SellerDocuments, DocumentVerificationPage,
} from './surfaces/storefront/documents.jsx';
import {
  AdminDocumentTemplates, AdminDocumentRepository, AdminDocumentReview,
  AdminDocumentRequirements, AdminExportDocumentSet,
} from './surfaces/admin/doc.jsx';
import {
  AdminReturns, AdminCases, AdminReturnRules, AdminReturnsReport,
} from './surfaces/admin/ret.jsx';
import {
  AdminStock, AdminWarehouses, AdminStockAdjustments, AdminUnpaidOrders, AdminReceiving,
  AdminTransfersAndCounts, AdminLots, AdminStockSync, AdminInventoryReports,
} from './surfaces/admin/inv.jsx';
import {
  AdminApiClients, AdminWebhooks, AdminIntegrationMessages, AdminConnectors, AdminPostings,
  AdminSubmissions, AdminGatewayConsole,
} from './surfaces/admin/int.jsx';
import {
  AdminDiscounts, AdminLoyalty, AdminCampaigns, AdminPopups, AdminContentApproval, AdminSeo,
  AdminSegments, AdminReferrals,
} from './surfaces/admin/mkt.jsx';
import {
  AdminSupportTickets, AdminCustomer360, AdminComplaints, AdminSupportDashboard,
  AdminReadyAnswers, AdminFraudReferrals, AdminFeedback, AdminSupportSettings,
  AdminAccountManagers,
} from './surfaces/admin/crm.jsx';
import {
  ReturnForm, AccountReturns, AccountCases, SellerReturns,
} from './surfaces/storefront/returns.jsx';
// PRD-CRM: the support screens of section 11.1
import {
  TicketForm, AccountTickets, TicketRating, AccountFeedback, AccountManager, ReportAProblem,
  HelpCentre, ContactUs,
} from './surfaces/storefront/support.jsx';
import {
  AccountSellerStatements, AccountSellerCommissionInvoices,
} from './surfaces/storefront/seller-money.jsx';
import {
  AccountRateSeller, AccountSellerHelp, AccountSellerPerformance,
} from './surfaces/storefront/seller-running.jsx';
import {
  AccountAddresses, AccountApplications, AccountInfo, AccountOrderDetails, AccountOrders, AccountRewards,
  AccountWishlist,
  AccountWallet, AccountStatement, Login,
  Register,
  AccountSavedSearches, AccountSearchHistory,
} from './surfaces/storefront/account.jsx';
import {
  AccountNotifications, OrderStatus, PublicTracking, SharedTracking,
} from './surfaces/storefront/tracking.jsx';
import {
  AcceptTerms, AccountActivity, AccountCompany, AccountDashboard, AccountHistory,
  AccountPreferences, AccountPrivacy, TradeApplication,
} from './surfaces/storefront/account-identity.jsx';
import { CookieSettings } from './surfaces/storefront/cookies.jsx';
import { ApprovalRequests, QuickOrder, SavedLists } from './surfaces/storefront/b2b.jsx';

import {
  AdminCategories, AdminCheckoutExceptions, AdminOrderDetails, AdminOrders, AdminPayments,
  AdminProductEdit, AdminProducts, AdminRoles, AdminShipments, AdminVendors,
  Dashboard,
} from './surfaces/admin/index.jsx';
import {
  AdminAccess, AdminAccounts, AdminCustomers, AdminPrivacy, AdminSecurity,
} from './surfaces/admin/iam.jsx';
import {
  AdminAuditTrail, AdminBreaches, AdminDataProtection, AdminSecurityOperations,
} from './surfaces/admin/sec.jsx';
import {
  AdminAcl, AdminCurrencies, AdminFeatureRegistry, AdminLanguages, AdminMessageTemplates,
  AdminPacks, AdminPaymentMethods, AdminSettings, AdminShippingMethods, AdminStores,
} from './surfaces/admin/configuration.jsx';
import {
  AdminAssistedOrders, AdminCartRules, AdminCheckoutNotices, AdminCreditAccounts,
  AdminDeliveryWindows,
} from './surfaces/admin/chk.jsx';
import {
  AdminPaymentRouting, AdminOutletPayments, AdminReconciliation, AdminFeeSchedules,
  AdminRefundApprovals, AdminChargebacks, AdminRiskRules, AdminPaymentsConsole, AdminTaxReports,
  AdminDisbursements,
  AdminTradeFinance,
  AdminFiscalSubmissions,
  AdminReceivables,
  AdminSellerPayments,
} from './surfaces/admin/pay.jsx';
import {
  AdminSellerApplications, AdminSellerDocuments, AdminSellerRequirements, AdminPlatformLists,
} from './surfaces/admin/sel.jsx';
import {
  AdminSellerVerification, AdminSellerTiers, AdminPayoutAccountApprovals,
} from './surfaces/admin/sel-verification.jsx';
import {
  AdminMarketplaceRules, AdminSellerStaffProfiles, AdminSellerBlacklist,
} from './surfaces/admin/sel-rules.jsx';
import {
  AdminCommissionRules, AdminSettlements, AdminCommissionInvoices,
} from './surfaces/admin/sel-money.jsx';
import {
  AdminSellerPerformance, AdminSellerReports, AdminRatingModeration, AdminSupplierPanels,
  AdminParticipantImport,
} from './surfaces/admin/sel-running.jsx';
import {
  AdminCategories as AdminCategoryTree, AdminProductEditor, AdminSkuPatterns,
} from './surfaces/admin/cat.jsx';
import {
  AdminCategorySchemas,
} from './surfaces/admin/cat-content.jsx';
import {
  AdminModerationQueue, AdminModerationQueues,
} from './surfaces/admin/cat-lifecycle.jsx';
import { AdminPriceLists, AdminMeasureUnits } from './surfaces/admin/cat-pricing.jsx';
import { AdminAssortments } from './surfaces/admin/cat-assortments.jsx';
import { AdminImport, AdminBundles } from './surfaces/admin/cat-build.jsx';
import { AdminListingPolicy } from './surfaces/admin/cat-policy.jsx';
import {
  AdminQuestions, AdminCompliance, AdminProductReviews, AdminPlacements, AdminFeeds,
} from './surfaces/admin/cat-engagement.jsx';
import {
  AdminCatalogueAnalytics, AdminCatalogueApi,
} from './surfaces/admin/cat-analytics.jsx';
import {
  AdminSearchRelevance, AdminTaxonomyProposals, AdminSellerBadges,
} from './surfaces/admin/src-governance.jsx';
import { UnifiedSearchPage } from './surfaces/storefront/unified-search.jsx';
import { AdminSearchTerms } from './surfaces/admin/src-analytics.jsx';
import { AdminCoverageAndOutlets } from './surfaces/admin/log-network.jsx';
import { AdminDeliveryFees } from './surfaces/admin/log-fees.jsx';
import { AdminFulfilment } from './surfaces/admin/log-fulfilment.jsx';
import { AdminLogisticsOperations } from './surfaces/admin/log-operations.jsx';
import { AdminLogisticsTasks, AdminLogisticsKpis, FieldRound } from './surfaces/admin/log-field.jsx';
import {
  AdminOrderStages, AdminOrderInterventions, AdminCurrentCarts, AdminOrderNumbering,
  AdminOrderHolds,
} from './surfaces/admin/ord-config.jsx';
import { AdminOrderProgrammes } from './surfaces/admin/ord-programmes.jsx';
import {
  AdminContracts, AdminLettersAndSecurities, AdminInvoices,
} from './surfaces/admin/ord-contracts.jsx';
import { SellerListingWizard } from './surfaces/admin/cat-wizard.jsx';
import { PaymentStatus, MobileMoneyWaiting, PaymentInstructions } from './surfaces/storefront/payment.jsx';
import {
  AdminChangeSets, AdminCountries, AdminHelpContent, AdminRetention,
} from './surfaces/admin/plt.jsx';
import {
  AdminInstanceProfile, AdminUpgradeRuns, AdminMigrationRuns, AdminMonitoring,
  AdminHostingProfile, AdminAccessibilityAudit, AdminFiscalCalendar, AdminEmailAccounts,
  AdminTranslation,
} from './surfaces/admin/plt-platform.jsx';
import {
  AdminEgovApplications, AdminEgovAgency, AdminEgovRemittance, AdminEgovOutlet,
} from './surfaces/admin/egv.jsx';
import { AdminFinancePartners, AdminSubsidySchemes } from './surfaces/admin/fin.jsx';
import { AdminServicePolicies, AdminServiceOrders, AdminServiceReports } from './surfaces/admin/svc.jsx';
import {
  AdminMoversReport, AdminExtracts, AdminKpiCatalogue, AdminAdSpend, AdminBiConnections,
  AdminOperatorMetrics, AdminPublicMetrics,
} from './surfaces/admin/rpt.jsx';
import {
  AdminSmsChannel, AdminChannelAccounts, AdminVoiceMenus, AdminPwaSettings, AdminAgentNetworks,
} from './surfaces/admin/chn.jsx';
import { InstallableSite, OfflinePage, AccountChannels } from './surfaces/storefront/chn.jsx';
import {
  AdminTranslationApprovals, AdminChatbot, AdminDocumentChecks, AdminAiRegister,
} from './surfaces/admin/ai.jsx';
import { AssistantPage, ChatWidget } from './surfaces/storefront/ai.jsx';
import { PublicTransparency } from './surfaces/storefront/transparency.jsx';
import {
  AccountServiceOrders, AccountBookings, AccountVouchers, AccountDownloads,
  AccountSellerResources, AccountSellerServiceOrders, VoucherRedemption, OutletVoucherRedemption,
} from './surfaces/storefront/svc.jsx';
import {
  AccountSellerFinance, AccountSellerRepayments, AccountSellerInvoiceFinance,
  AccountFinanceConsents, AccountFinanceReferrals, AccountInsurance,
} from './surfaces/storefront/fin.jsx';
import {
  AdminEmailTemplates, AdminNotificationDefinitions, AdminNotificationLog,
} from './surfaces/admin/trk.jsx';
import {
  AdminOutreach, AdminSellerShipments, AdminTrackAndTrace, AdminTrackingConfiguration,
} from './surfaces/admin/trk-hub.jsx';
import { AdminPlugins } from './surfaces/admin/system.jsx';
import {
  AdminConsole, BulkEdit, ExtensionRegister, Maintenance, ScheduleTasks, SystemLog, Widgets,
} from './surfaces/admin/adm001.jsx';
import {
  Eligibility, Rules, Templates, TransactionTypes, UploadPolicy, Workflows,
} from './surfaces/admin/adm-config.jsx';
import {
  Alerts, Approvals, Exceptions, OperationsConsole,
} from './surfaces/admin/adm-operations.jsx';

const store = (el) => <StorefrontShell>{el}</StorefrontShell>;

function Boot({ children }) {
  const { busy, error, meta } = useProduct();
  if (error) {
    return (
      <div className="p-6 max-w-xl mx-auto">
        <Alert tone="error" title="The prototype could not start">{error}</Alert>
      </div>
    );
  }
  if (busy && !meta) {
    return <div className="p-10"><Spinner label="Applying the client configuration pack and seeding synthetic data" /></div>;
  }
  return children;
}

export default function App() {
  return (
    <ProductProvider>
      <div className="min-h-screen flex flex-col">
        <div className="flex-1 min-h-0">
          <Boot>
            <Routes>
              {/* storefront - DefaultClean */}
              <Route path="/" element={store(<Home />)} />
              <Route path="/search" element={store(<ProductList mode="search" />)} />
              <Route path="/category/:categoryId" element={store(<ProductList mode="category" />)} />
              <Route path="/product/:id" element={store(<ProductDetails />)} />
              <Route path="/manufacturer/:id" element={store(<ProducerPage />)} />
              <Route path="/search-everything" element={store(<UnifiedSearchPage />)} />
              <Route path="/t/:systemName" element={store(<TopicPage />)} />
              <Route path="/tag/:id" element={store(<TagPage />)} />
              <Route path="/compare" element={store(<ComparePage />)} />
              <Route path="/services" element={store(<ServicesAreaPage />)} />
              <Route path="/cart" element={store(<Cart />)} />
              <Route path="/checkout" element={store(<Checkout />)} />
              <Route path="/account/quick-order" element={store(<QuickOrder />)} />
              <Route path="/account/saved-lists" element={store(<SavedLists />)} />
              <Route path="/account/approvals" element={store(<ApprovalRequests />)} />
              <Route path="/order-completed" element={store(<OrderCompleted />)} />
              <Route path="/login" element={store(<Login />)} />
              <Route path="/register" element={store(<Register />)} />
              <Route path="/order-status" element={store(<OrderStatus />)} />
              <Route path="/payment-status/:orderNumber" element={store(<PaymentStatus />)} />
              <Route path="/payment/mobile/:providerRef" element={store(<MobileMoneyWaiting />)} />
              <Route path="/payment/instructions/:orderNumber" element={store(<PaymentInstructions />)} />
              <Route path="/track/share/:token" element={store(<SharedTracking />)} />
              <Route path="/track/:trackingNumber" element={store(<PublicTracking />)} />
              <Route path="/account" element={store(<AccountInfo />)} />
              <Route path="/account/orders" element={store(<AccountOrders />)} />
              <Route path="/account/orders/:orderNumber" element={store(<AccountOrderDetails />)} />
              <Route path="/account/addresses" element={store(<AccountAddresses />)} />
              <Route path="/account/wishlist" element={store(<AccountWishlist />)} />
              <Route path="/account/rewards" element={store(<AccountRewards />)} />
              <Route path="/account/applications" element={store(<AccountApplications />)} />
              <Route path="/account/saved-searches" element={store(<AccountSavedSearches />)} />
              <Route path="/account/search-history" element={store(<AccountSearchHistory />)} />
              <Route path="/account/wallet" element={store(<AccountWallet />)} />
              <Route path="/account/statement" element={store(<AccountStatement />)} />
              <Route path="/account/seller" element={store(<AccountSellerApplication />)} />
              <Route path="/account/seller/terms" element={store(<AccountSellerTerms />)} />
              <Route path="/account/seller/orders" element={store(<AccountSellerOrders />)} />
              <Route path="/account/quote-requests" element={store(<AccountQuoteRequests />)} />
              <Route path="/account/contracts" element={store(<AccountContracts />)} />
              <Route path="/account/proformas" element={store(<AccountProformas />)} />
              <Route path="/account/documents" element={store(<AccountDocuments />)} />
              <Route path="/account/seller/documents" element={store(<SellerDocuments />)} />
              <Route path="/documents/verify/:verificationCode" element={store(<DocumentVerificationPage />)} />
              <Route path="/support/ask" element={store(<TicketForm />)} />
              <Route path="/support/contact" element={store(<ContactUs />)} />
              <Route path="/support/help-centre" element={store(<HelpCentre />)} />
              <Route path="/account/tickets" element={store(<AccountTickets />)} />
              <Route path="/account/tickets/rate/:token" element={store(<TicketRating />)} />
              <Route path="/account/feedback" element={store(<AccountFeedback />)} />
              <Route path="/account/account-manager" element={store(<AccountManager />)} />
              <Route path="/account/orders/:orderNumber/report-a-problem" element={store(<ReportAProblem />)} />
              <Route path="/account/returns/new/:orderNumber" element={store(<ReturnForm />)} />
              <Route path="/account/returns" element={store(<AccountReturns />)} />
              <Route path="/account/cases" element={store(<AccountCases />)} />
              <Route path="/account/seller/returns" element={store(<SellerReturns />)} />
              <Route path="/account/seller/quotes" element={store(<AccountSellerQuotes />)} />
              <Route path="/account/seller/verification" element={store(<AccountSellerVerification />)} />
              <Route path="/account/seller/payout-accounts" element={store(<AccountPayoutAccounts />)} />
              <Route path="/account/seller/staff" element={store(<AccountSellerStaff />)} />
              <Route path="/account/seller/locations" element={store(<AccountSellerLocations />)} />
              <Route path="/account/seller/delivery-coverage" element={store(<AccountSellerCoverage />)} />
              <Route path="/account/seller/vacation" element={store(<AccountSellerVacation />)} />
              <Route path="/account/seller/appeal" element={store(<AccountSellerAppeal />)} />
              <Route path="/account/seller/statements" element={store(<AccountSellerStatements />)} />
              <Route path="/account/seller/commission-invoices" element={store(<AccountSellerCommissionInvoices />)} />
              <Route path="/account/seller/performance" element={store(<AccountSellerPerformance />)} />
              <Route path="/account/seller/help" element={store(<AccountSellerHelp />)} />
              <Route path="/account/rate-a-seller" element={store(<AccountRateSeller />)} />
              <Route path="/vendor/:id" element={store(<VendorPage />)} />
              <Route path="/apply-to-sell" element={store(<ApplyToSell />)} />
              <Route path="/account/dashboard" element={store(<AccountDashboard />)} />
              <Route path="/account/history" element={store(<AccountHistory />)} />
              <Route path="/account/preferences" element={store(<AccountPreferences />)} />
              <Route path="/account/notifications" element={store(<AccountNotifications />)} />
              <Route path="/account/privacy" element={store(<AccountPrivacy />)} />
              <Route path="/account/activity" element={store(<AccountActivity />)} />
              <Route path="/account/company" element={store(<AccountCompany />)} />
              <Route path="/account/trade-application" element={store(<TradeApplication />)} />
              <Route path="/customer/accept-terms" element={store(<AcceptTerms />)} />
              <Route path="/cookie-settings" element={store(<CookieSettings />)} />

              {/* administration */}
              <Route path="/admin" element={<Dashboard />} />
              <Route path="/admin/console" element={<AdminConsole />} />
              <Route path="/admin/catalog/products" element={<AdminProducts />} />
              <Route path="/admin/catalog/bulk-edit" element={<BulkEdit />} />
              <Route path="/admin/catalog/products/:id" element={<AdminProductEditor />} />
              <Route path="/admin/customers" element={<AdminCustomers />} />
              <Route path="/admin/customers/security" element={<AdminSecurity />} />
              <Route path="/admin/customers/access" element={<AdminAccess />} />
              <Route path="/admin/customers/privacy" element={<AdminPrivacy />} />
              <Route path="/admin/customers/business" element={<AdminAccounts />} />
              <Route path="/admin/configuration/settings" element={<AdminSettings />} />
              <Route path="/admin/configuration/packs" element={<AdminPacks />} />
              <Route path="/admin/configuration/change-sets" element={<AdminChangeSets />} />
              <Route path="/admin/configuration/feature-registry" element={<AdminFeatureRegistry />} />
              <Route path="/admin/configuration/stores" element={<AdminStores />} />
              <Route path="/admin/configuration/languages" element={<AdminLanguages />} />
              <Route path="/admin/configuration/currencies" element={<AdminCurrencies />} />
              <Route path="/admin/configuration/countries" element={<AdminCountries />} />
              <Route path="/admin/configuration/payment-methods" element={<AdminPaymentMethods />} />
              <Route path="/admin/configuration/payment-routing" element={<AdminPaymentRouting />} />
              <Route path="/admin/outlet/payments" element={<AdminOutletPayments />} />
              <Route path="/admin/sales/reconciliation" element={<AdminReconciliation />} />
              <Route path="/admin/sales/refund-approvals" element={<AdminRefundApprovals />} />
              <Route path="/admin/sales/chargebacks" element={<AdminChargebacks />} />
              <Route path="/admin/sales/payments-console" element={<AdminPaymentsConsole />} />
              <Route path="/admin/sales/tax" element={<AdminTaxReports />} />
              <Route path="/admin/sales/disbursements" element={<AdminDisbursements />} />
              <Route path="/admin/sales/trade-finance" element={<AdminTradeFinance />} />
              <Route path="/admin/sales/e-invoicing" element={<AdminFiscalSubmissions />} />
              <Route path="/admin/sales/receivables" element={<AdminReceivables />} />
              <Route path="/admin/sales/my-payments" element={<AdminSellerPayments />} />
              <Route path="/admin/customers/seller-applications" element={<AdminSellerApplications />} />
              <Route path="/admin/customers/seller-documents" element={<AdminSellerDocuments />} />
              <Route path="/admin/customers/platform-lists" element={<AdminPlatformLists />} />
              <Route path="/admin/customers/seller-verification" element={<AdminSellerVerification />} />
              <Route path="/admin/customers/payout-account-approvals" element={<AdminPayoutAccountApprovals />} />
              <Route path="/admin/configuration/seller-tiers" element={<AdminSellerTiers />} />
              <Route path="/admin/configuration/marketplace-rules" element={<AdminMarketplaceRules />} />
              <Route path="/admin/configuration/seller-staff" element={<AdminSellerStaffProfiles />} />
              <Route path="/admin/customers/seller-blacklist" element={<AdminSellerBlacklist />} />
              <Route path="/admin/configuration/commission" element={<AdminCommissionRules />} />
              <Route path="/admin/sales/settlements" element={<AdminSettlements />} />
              <Route path="/admin/sales/commission-invoices" element={<AdminCommissionInvoices />} />
              <Route path="/admin/customers/seller-performance" element={<AdminSellerPerformance />} />
              <Route path="/admin/customers/seller-ratings" element={<AdminRatingModeration />} />
              <Route path="/admin/customers/supplier-panels" element={<AdminSupplierPanels />} />
              <Route path="/admin/customers/participant-import" element={<AdminParticipantImport />} />
              <Route path="/admin/reports/sellers" element={<AdminSellerReports />} />
              <Route path="/admin/configuration/seller-requirements" element={<AdminSellerRequirements />} />
              <Route path="/admin/configuration/fee-schedules" element={<AdminFeeSchedules />} />
              <Route path="/admin/configuration/risk-rules" element={<AdminRiskRules />} />
              <Route path="/admin/configuration/shipping-methods" element={<AdminShippingMethods />} />
              <Route path="/admin/configuration/delivery-windows" element={<AdminDeliveryWindows />} />
              <Route path="/admin/configuration/cart-rules" element={<AdminCartRules />} />
              <Route path="/admin/configuration/checkout-notices" element={<AdminCheckoutNotices />} />
              <Route path="/admin/configuration/acl" element={<AdminAcl />} />
              <Route path="/admin/configuration/retention" element={<AdminRetention />} />
              <Route path="/admin/content/help" element={<AdminHelpContent />} />
              {/* PRD-PLT section 11.1: the platform screens */}
              <Route path="/admin/system/instance" element={<AdminInstanceProfile />} />
              <Route path="/admin/system/upgrade-runs" element={<AdminUpgradeRuns />} />
              <Route path="/admin/system/migration-runs" element={<AdminMigrationRuns />} />
              <Route path="/admin/system/monitoring" element={<AdminMonitoring />} />
              <Route path="/admin/system/hosting" element={<AdminHostingProfile />} />
              <Route path="/admin/system/accessibility" element={<AdminAccessibilityAudit />} />
              <Route path="/admin/configuration/fiscal-calendar" element={<AdminFiscalCalendar />} />
              <Route path="/admin/configuration/email-accounts" element={<AdminEmailAccounts />} />
              <Route path="/admin/configuration/translation" element={<AdminTranslation />} />
              {/* PRD-EGV section 11.1: the e-Government screens */}
              <Route path="/admin/sales/egov-applications" element={<AdminEgovApplications />} />
              <Route path="/admin/customers/egov-agency" element={<AdminEgovAgency />} />
              <Route path="/admin/reports/egov-remittance" element={<AdminEgovRemittance />} />
              <Route path="/admin/sales/egov-counter" element={<AdminEgovOutlet />} />
              {/* PRD-RPT section 11.1: the analytics screens */}
              <Route path="/admin/reports/movers" element={<AdminMoversReport />} />
              <Route path="/admin/configuration/extracts" element={<AdminExtracts />} />
              <Route path="/admin/reports/kpi-catalogue" element={<AdminKpiCatalogue />} />
              <Route path="/admin/reports/ad-spend" element={<AdminAdSpend />} />
              <Route path="/admin/configuration/reporting-connections" element={<AdminBiConnections />} />
              <Route path="/admin/reports/operator-metrics" element={<AdminOperatorMetrics />} />
              <Route path="/admin/content/public-figures" element={<AdminPublicMetrics />} />
              <Route path="/in-numbers" element={<PublicTransparency />} />

              {/* PRD-CHN section 11.1: the channel screens */}
              <Route path="/admin/configuration/sms" element={<AdminSmsChannel />} />
              <Route path="/admin/configuration/channel-accounts" element={<AdminChannelAccounts />} />
              <Route path="/admin/configuration/phone-menus" element={<AdminVoiceMenus />} />
              <Route path="/admin/configuration/installable-website" element={<AdminPwaSettings />} />
              <Route path="/admin/customers/agent-networks" element={<AdminAgentNetworks />} />
              <Route path="/use-on-your-phone" element={<InstallableSite />} />
              <Route path="/offline" element={<OfflinePage />} />
              <Route path="/account/channels" element={<AccountChannels />} />

              {/* PRD-AI section 11.1: the AI screens */}
              <Route path="/admin/configuration/translation-approvals" element={<AdminTranslationApprovals />} />
              <Route path="/admin/configuration/assistant" element={<AdminChatbot />} />
              <Route path="/admin/customers/document-checks" element={<AdminDocumentChecks />} />
              <Route path="/admin/system/ai-register" element={<AdminAiRegister />} />
              <Route path="/ask-us" element={<AssistantPage />} />

              {/* PRD-SVC section 11.1: the services screens */}
              <Route path="/admin/configuration/service-policies" element={<AdminServicePolicies />} />
              <Route path="/admin/sales/service-orders" element={<AdminServiceOrders />} />
              <Route path="/admin/reports/service-reports" element={<AdminServiceReports />} />
              <Route path="/account/service-orders" element={<AccountServiceOrders />} />
              <Route path="/account/bookings" element={<AccountBookings />} />
              <Route path="/account/vouchers" element={<AccountVouchers />} />
              <Route path="/account/downloads" element={<AccountDownloads />} />
              <Route path="/account/seller/resources" element={<AccountSellerResources />} />
              <Route path="/account/seller/service-orders" element={<AccountSellerServiceOrders />} />
              <Route path="/account/seller/vouchers" element={<VoucherRedemption />} />
              <Route path="/outlet/vouchers" element={<OutletVoucherRedemption />} />

              {/* PRD-FIN section 11.1: the financial-services screens */}
              <Route path="/account/seller/finance" element={<AccountSellerFinance />} />
              <Route path="/account/seller/repayments" element={<AccountSellerRepayments />} />
              <Route path="/account/seller/invoice-finance" element={<AccountSellerInvoiceFinance />} />
              <Route path="/account/finance-consents" element={<AccountFinanceConsents />} />
              <Route path="/account/finance-referrals" element={<AccountFinanceReferrals />} />
              <Route path="/account/insurance" element={<AccountInsurance />} />
              <Route path="/admin/configuration/finance-partners" element={<AdminFinancePartners />} />
              <Route path="/admin/promotions/subsidy-schemes" element={<AdminSubsidySchemes />} />
              <Route path="/admin/content/message-templates" element={<AdminEmailTemplates />} />
              <Route path="/admin/content/notifications" element={<AdminNotificationDefinitions />} />
              <Route path="/admin/content/locale-resources" element={<AdminMessageTemplates />} />
              <Route path="/admin/system/notification-log" element={<AdminNotificationLog />} />
              <Route path="/admin/operations/track-and-trace" element={<AdminTrackAndTrace />} />
              <Route path="/admin/operations/notices" element={<AdminOutreach />} />
              <Route path="/admin/sales/orders" element={<AdminOrders />} />
              <Route path="/admin/configuration/order-stages" element={<AdminOrderStages />} />
              <Route path="/admin/sales/order-changes" element={<AdminOrderInterventions />} />
              <Route path="/admin/sales/current-carts" element={<AdminCurrentCarts />} />
              <Route path="/admin/sales/holds" element={<AdminOrderHolds />} />
              <Route path="/admin/sales/programmes" element={<AdminOrderProgrammes />} />
              <Route path="/admin/sales/contracts" element={<AdminContracts />} />
              <Route path="/admin/sales/letters-and-guarantees" element={<AdminLettersAndSecurities />} />
              <Route path="/admin/configuration/invoices" element={<AdminInvoices />} />
              <Route path="/admin/content/document-templates" element={<AdminDocumentTemplates />} />
              <Route path="/admin/sales/documents" element={<AdminDocumentRepository />} />
              <Route path="/admin/system/document-review" element={<AdminDocumentReview />} />
              <Route path="/admin/configuration/document-requirements" element={<AdminDocumentRequirements />} />
              <Route path="/admin/sales/export-papers" element={<AdminExportDocumentSet />} />
              <Route path="/admin/catalog/stock" element={<AdminStock />} />
              <Route path="/admin/configuration/warehouses" element={<AdminWarehouses />} />
              <Route path="/admin/catalog/stock-adjustments" element={<AdminStockAdjustments />} />
              <Route path="/admin/sales/unpaid-orders" element={<AdminUnpaidOrders />} />
              <Route path="/admin/catalog/goods-in" element={<AdminReceiving />} />
              <Route path="/admin/catalog/moves-and-counts" element={<AdminTransfersAndCounts />} />
              <Route path="/admin/catalog/batches" element={<AdminLots />} />
              <Route path="/admin/system/stock-sync" element={<AdminStockSync />} />
              <Route path="/admin/reports/inventory" element={<AdminInventoryReports />} />
              <Route path="/admin/configuration/api-clients" element={<AdminApiClients />} />
              <Route path="/admin/configuration/notifications-out" element={<AdminWebhooks />} />
              <Route path="/admin/system/outbound-messages" element={<AdminIntegrationMessages />} />
              <Route path="/admin/configuration/connections" element={<AdminConnectors />} />
              <Route path="/admin/sales/accounts-posting" element={<AdminPostings />} />
              <Route path="/admin/reports/government-submissions" element={<AdminSubmissions />} />
              <Route path="/admin/configuration/integration-console" element={<AdminGatewayConsole />} />
              <Route path="/seller/notifications" element={<AdminWebhooks sellerView />} />
              <Route path="/admin/promotions/discounts" element={<AdminDiscounts />} />
              <Route path="/admin/promotions/gift-cards" element={<AdminLoyalty />} />
              <Route path="/admin/promotions/newsletter" element={<AdminCampaigns />} />
              <Route path="/admin/promotions/popups" element={<AdminPopups />} />
              <Route path="/admin/content/approval" element={<AdminContentApproval />} />
              <Route path="/admin/configuration/search-engines" element={<AdminSeo />} />
              <Route path="/admin/customers/groups" element={<AdminSegments />} />
              <Route path="/admin/promotions/partners" element={<AdminReferrals />} />
              <Route path="/admin/customers/support-tickets" element={<AdminSupportTickets />} />
              <Route path="/admin/customers/at-a-glance" element={<AdminCustomer360 />} />
              <Route path="/admin/customers/complaints" element={<AdminComplaints />} />
              <Route path="/admin/customers/fraud-referrals" element={<AdminFraudReferrals />} />
              <Route path="/admin/customers/feedback" element={<AdminFeedback />} />
              <Route path="/admin/customers/account-managers" element={<AdminAccountManagers />} />
              <Route path="/admin/reports/support" element={<AdminSupportDashboard />} />
              <Route path="/admin/content/ready-made-answers" element={<AdminReadyAnswers />} />
              <Route path="/admin/configuration/support" element={<AdminSupportSettings />} />
              <Route path="/admin/sales/returns" element={<AdminReturns />} />
              <Route path="/admin/sales/cases" element={<AdminCases />} />
              <Route path="/admin/configuration/return-rules" element={<AdminReturnRules />} />
              <Route path="/admin/reports/returns" element={<AdminReturnsReport />} />
              <Route path="/admin/configuration/order-numbers" element={<AdminOrderNumbering />} />
              <Route path="/admin/sales/orders/:orderNumber" element={<AdminOrderDetails />} />
              <Route path="/admin/sales/checkout-exceptions" element={<AdminCheckoutExceptions />} />
              <Route path="/admin/sales/assisted-orders" element={<AdminAssistedOrders />} />
              <Route path="/admin/customers/credit-accounts" element={<AdminCreditAccounts />} />
              <Route path="/admin/sales/payments" element={<AdminPayments />} />
              <Route path="/admin/sales/shipments" element={<AdminSellerShipments />} />
              <Route path="/admin/sales/shipment-list" element={<AdminShipments />} />
              <Route path="/admin/catalog/categories" element={<AdminCategoryTree />} />
              <Route path="/admin/catalog/category-requirements" element={<AdminCategorySchemas />} />
              <Route path="/admin/catalog/listings-to-review" element={<AdminModerationQueue />} />
              <Route path="/admin/catalog/review-queues" element={<AdminModerationQueues />} />
              <Route path="/admin/catalog/units-of-measure" element={<AdminMeasureUnits />} />
              <Route path="/admin/catalog/company-assortments" element={<AdminAssortments />} />
              <Route path="/admin/catalog/import-export" element={<AdminImport />} />
              <Route path="/admin/catalog/bundles" element={<AdminBundles />} />
              <Route path="/admin/catalog/listing-policy" element={<AdminListingPolicy />} />
              <Route path="/admin/catalog/questions" element={<AdminQuestions />} />
              <Route path="/admin/catalog/product-reviews" element={<AdminProductReviews />} />
              <Route path="/admin/catalog/compliance" element={<AdminCompliance />} />
              <Route path="/admin/promotions/placements" element={<AdminPlacements />} />
              <Route path="/admin/promotions/seller-badges" element={<AdminSellerBadges />} />
              <Route path="/admin/catalog/category-proposals" element={<AdminTaxonomyProposals />} />
              <Route path="/admin/configuration/search-relevance" element={<AdminSearchRelevance />} />
              <Route path="/admin/reports/search-terms" element={<AdminSearchTerms />} />
              <Route path="/admin/configuration/coverage-and-outlets" element={<AdminCoverageAndOutlets />} />
              <Route path="/admin/configuration/delivery-fees" element={<AdminDeliveryFees />} />
              <Route path="/admin/fulfilment" element={<AdminFulfilment />} />
              <Route path="/admin/delivery-operations" element={<AdminLogisticsOperations />} />
              <Route path="/admin/logistics-tasks" element={<AdminLogisticsTasks />} />
              <Route path="/admin/reports/delivery-performance" element={<AdminLogisticsKpis />} />
              <Route path="/field/round" element={<FieldRound />} />
              <Route path="/admin/configuration/feeds" element={<AdminFeeds />} />
              <Route path="/admin/configuration/catalogue-api" element={<AdminCatalogueApi />} />
              <Route path="/admin/reports/catalogue-analytics" element={<AdminCatalogueAnalytics />} />
              <Route path="/admin/catalog/new-listing" element={<SellerListingWizard />} />
              <Route path="/admin/configuration/sku-patterns" element={<AdminSkuPatterns />} />
              <Route path="/admin/catalog/price-lists" element={<AdminPriceLists />} />
              <Route path="/admin/customers/roles" element={<AdminRoles />} />
              <Route path="/admin/customers/vendors" element={<AdminVendors />} />
              <Route path="/admin/configuration/tracking" element={<AdminTrackingConfiguration />} />
              <Route path="/admin/configuration/widgets" element={<Widgets />} />
              <Route path="/admin/system/schedule-tasks" element={<ScheduleTasks />} />
              <Route path="/admin/system/log" element={<SystemLog />} />
              <Route path="/admin/system/maintenance" element={<Maintenance />} />
              <Route path="/admin/system/extension-register" element={<ExtensionRegister />} />
              <Route path="/admin/system/audit-trail" element={<AdminAuditTrail />} />
              <Route path="/admin/system/data-protection" element={<AdminDataProtection />} />
              <Route path="/admin/system/breaches" element={<AdminBreaches />} />
              <Route path="/admin/system/security-operations" element={<AdminSecurityOperations />} />
              <Route path="/admin/configuration/workflows" element={<Workflows />} />
              <Route path="/admin/configuration/rules" element={<Rules />} />
              <Route path="/admin/configuration/transaction-types" element={<TransactionTypes />} />
              <Route path="/admin/configuration/eligibility" element={<Eligibility />} />
              <Route path="/admin/configuration/upload-policy" element={<UploadPolicy />} />
              <Route path="/admin/configuration/templates" element={<Templates />} />
              <Route path="/admin/operations" element={<OperationsConsole />} />
              <Route path="/admin/operations/approvals" element={<Approvals />} />
              <Route path="/admin/operations/exceptions" element={<Exceptions />} />
              <Route path="/admin/operations/alerts" element={<Alerts />} />
              <Route path="/admin/plugins" element={<AdminPlugins />} />


              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Boot>
        </div>
      </div>
    </ProductProvider>
  );
}
