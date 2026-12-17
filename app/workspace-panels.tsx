'use client';
import dynamic from 'next/dynamic';

function WorkspaceLoading({ error, retry }: { error?: Error | null; retry?: () => void }) {
  if (!error) return <p className="overview-state" role="status">Loading workspace…</p>;
  return <div className="alert" role="alert">
    <p>This workspace could not load.</p>
    {retry && <button className="small" type="button" onClick={retry}>Retry workspace</button>}{' '}
    <button className="small" type="button" onClick={() => window.location.reload()}>Reload app</button>
  </div>;
}

export const CorporationPanel = dynamic(() => import('./corporation-panel'), { loading: WorkspaceLoading });
export const CharacterPanel = dynamic(() => import('./character-panel'), { loading: WorkspaceLoading });
export const SupplyPanel = dynamic(() => import('./supply-panel'), { loading: WorkspaceLoading });
export const ManufacturingPanel = dynamic(() => import('./manufacturing-panel'), { loading: WorkspaceLoading });
export const CharacterAnalyticsPanel = dynamic(() => import('./character-analytics-panel'), { loading: WorkspaceLoading });
export const CloneAnalyticsPanel = dynamic(() => import('./clone-analytics-panel'), { loading: WorkspaceLoading });
export const WalletAnalyticsPanel = dynamic(() => import('./wallet-analytics-panel'), { loading: WorkspaceLoading });
export const WalletHistoryPanel = dynamic(() => import('./wallet-history-panel'), { loading: WorkspaceLoading });
export const InventoryAnalyticsPanel = dynamic(() => import('./inventory-analytics-panel'), { loading: WorkspaceLoading });
export const IndustryAnalyticsPanel = dynamic(() => import('./industry-analytics-panel'), { loading: WorkspaceLoading });
export const HistoricalOrdersPanel = dynamic(() => import('./historical-orders-panel'), { loading: WorkspaceLoading });
export const OrderAnalyticsPanel = dynamic(() => import('./order-analytics-panel'), { loading: WorkspaceLoading });
export const MarketTransactionsPanel = dynamic(() => import('./market-transactions-panel'), { loading: WorkspaceLoading });
export const ContractsAnalyticsPanel = dynamic(() => import('./contracts-analytics-panel'), { loading: WorkspaceLoading });
export const CalendarAnalyticsPanel = dynamic(() => import('./calendar-analytics-panel'), { loading: WorkspaceLoading });
export const PersonalFreelancePanel = dynamic(() => import('./personal-freelance-panel'), { loading: WorkspaceLoading });
export const SavedFittingsPanel = dynamic(() => import('./saved-fittings-panel'), { loading: WorkspaceLoading });
export const MailAnalyticsPanel = dynamic(() => import('./mail-analytics-panel'), { loading: WorkspaceLoading });
export const ContactsAnalyticsPanel = dynamic(() => import('./contacts-analytics-panel'), { loading: WorkspaceLoading });
export const NotificationsAnalyticsPanel = dynamic(() => import('./notifications-analytics-panel'), { loading: WorkspaceLoading });
export const MarketHistoryPanel = dynamic(() => import('./market-history-panel'), { loading: WorkspaceLoading });
export const BlueprintAnalyticsPanel = dynamic(() => import('./blueprint-analytics-panel'), { loading: WorkspaceLoading });
