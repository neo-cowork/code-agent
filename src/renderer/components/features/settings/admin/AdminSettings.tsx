import { AdminEntitlements } from './AdminEntitlements';
import { AdminRelays } from './AdminRelays';
import { AdminUsers } from './AdminUsers';

export function AdminSettings({ tab, selectedUserId, onManageAccess }: {
  tab: 'adminUsers' | 'adminEntitlements' | 'adminRelays';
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
  }
}
