import { describe, it, expect, vi, beforeEach } from 'vitest';
import { computed, defineComponent } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';

const { sdk } = vi.hoisted(() => ({
  sdk: { userStore: null as any, getCurrentUser: vi.fn() }
}));

vi.mock('@directus/extensions-sdk', () => ({
  useStores: () => ({ useUserStore: () => sdk.userStore }),
  useApi: () => ({})
}));

vi.mock('@/services/api-client', () => ({
  createApiClient: () => ({ getCurrentUser: sdk.getCurrentUser })
}));

vi.mock('@/utils/logger-wrapper', () => ({
  logDebug: vi.fn()
}));

import { usePermissionChecks } from '@/composables/usePermissionChecks';
import type { ExpandableBlocksOptions } from '@/types';

const ADMIN_ROLE = { id: 'role-admin', name: 'Administrator' };
const EDITOR_ROLE = { id: 'role-editor', name: 'Editor' };

/**
 * User store shape of Directus 11.11 and 12.5.1 (identical): currentUser is /users/me
 * with `role.id` only, merged with /policies/me/globals (admin_access, app_access) and
 * /roles/me; `isAdmin` is a getter derived from currentUser.admin_access.
 */
function directusUserStore(role: { id: string }, adminAccess: boolean) {
  return {
    currentUser: {
      id: 'user-1',
      role: { id: role.id },
      admin_access: adminAccess,
      app_access: true,
      roles: [{ id: role.id }]
    },
    isAdmin: adminAccess
  };
}

function withSetup(options: Partial<ExpandableBlocksOptions> = {}) {
  let result!: ReturnType<typeof usePermissionChecks>;
  mount(defineComponent({
    setup() {
      result = usePermissionChecks(computed(() => options as ExpandableBlocksOptions));
      return () => null;
    }
  }));
  return result;
}

describe('usePermissionChecks', () => {
  beforeEach(() => {
    sdk.getCurrentUser.mockReset();
  });

  it('treats a policy admin (Directus 11/12 user store) as admin', async () => {
    sdk.userStore = directusUserStore(ADMIN_ROLE, true);
    sdk.getCurrentUser.mockResolvedValue({ id: 'user-1', role: ADMIN_ROLE });

    const checks = withSetup({ rolesCanDelete: ['Editor'] });
    await flushPromises();

    expect(checks.hasPermission(['Editor'])).toBe(true);
    expect(checks.canDelete.value).toBe(true);
  });

  it('falls back to currentUser.admin_access when the store has no isAdmin getter', async () => {
    const store = directusUserStore(ADMIN_ROLE, true);
    sdk.userStore = { currentUser: store.currentUser };
    sdk.getCurrentUser.mockResolvedValue({ id: 'user-1', role: ADMIN_ROLE });

    const checks = withSetup();
    await flushPromises();

    expect(checks.hasPermission(['Editor'])).toBe(true);
  });

  it('keeps the legacy role.admin_access flag as last fallback', () => {
    sdk.userStore = { currentUser: { id: 'user-1', role: { id: ADMIN_ROLE.id, admin_access: true } } };
    sdk.getCurrentUser.mockResolvedValue(null);

    const checks = withSetup();

    expect(checks.hasPermission(['Editor'])).toBe(true);
  });

  it('checks a non-admin by role name resolved from /users/me', async () => {
    sdk.userStore = directusUserStore(EDITOR_ROLE, false);
    sdk.getCurrentUser.mockResolvedValue({ id: 'user-1', role: EDITOR_ROLE });

    const checks = withSetup({ rolesCanDelete: ['Administrator'], rolesCanSort: ['editor'] });
    await flushPromises();

    expect(checks.hasPermission(['editor'])).toBe(true);
    expect(checks.hasPermission(['Administrator'])).toBe(false);
    expect(checks.canSort.value).toBe(true);
    expect(checks.canDelete.value).toBe(false);
  });

  it('does not mutate the Directus user store', async () => {
    sdk.userStore = directusUserStore(EDITOR_ROLE, false);
    sdk.getCurrentUser.mockResolvedValue({ id: 'user-1', role: EDITOR_ROLE });

    withSetup();
    await flushPromises();

    expect(sdk.userStore.currentUser.role).toEqual({ id: EDITOR_ROLE.id });
  });
});
