import type { AdminSettingsTab } from '../../../../utils/settingsTabs';
import { AdminErrors } from './AdminErrors';
import { AdminFeedback } from './AdminFeedback';
import { AdminPostLaunchQuality } from './AdminPostLaunchQuality';
import { AdminSessions } from './AdminSessions';
import { AdminEntitlements } from './AdminEntitlements';
import { AdminRelays } from './AdminRelays';
import { AdminUsers } from './AdminUsers';

export function AdminSettings({ tab, selectedUserId, onManageAccess }: {
  tab: AdminSettingsTab;
  selectedUserId?: string;
  onManageAccess: (userId: string) => void;
}) {
  switch (tab) {
    case 'adminUsers':
      return <AdminUsers onManageAccess={onManageAccess} />;
    case 'adminEntitlements':
      return <AdminEntitlements selectedUserId={selectedUserId} />;
    case 'adminRelays':
      return <AdminRelays />;
    case 'adminSessions':
      return <AdminSessions />;
    case 'adminQuality':
      return <AdminPostLaunchQuality />;
    case 'adminErrors':
      return <AdminErrors />;
    case 'adminFeedback':
      return <AdminFeedback />;
  }
}
