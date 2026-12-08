/**
 * Field-level permissions as the Directus app applies them to forms: fields the user may not read
 * are hidden, fields outside the create (new item) or update permission are read-only.
 */

import type { DirectusPermissionsStore, DirectusUserStore } from '../types/directus';
import type { FieldPermissions } from '../types/composable-context';

/** Field list of a permission that covers every field */
const ALL_FIELDS = '*';

export interface FieldPermissionStores {
  permissionsStore?: DirectusPermissionsStore | null;
  userStore?: DirectusUserStore | null;
}

/** Fields of a collection the user may read and write; admins and '*' are unrestricted (null) */
export function resolveFieldPermissions(
  { permissionsStore, userStore }: FieldPermissionStores,
  collection: string,
  action: 'create' | 'update',
): FieldPermissions {
  if (!permissionsStore?.getPermission || userStore?.isAdmin === true) return { readable: null, writable: null };

  const readFields = permissionsStore.getPermission(collection, 'read')?.fields;
  const writeFields = permissionsStore.getPermission(collection, action)?.fields;
  return {
    readable: readFields && !readFields.includes(ALL_FIELDS) ? readFields : null,
    writable: writeFields?.includes(ALL_FIELDS) ? null : (writeFields ?? []),
  };
}

/** The user may see the field */
export function canReadField(permissions: FieldPermissions | undefined, field: string): boolean {
  return !permissions?.readable || permissions.readable.includes(field);
}

/** A copy of the field that the form shows read-only (the field itself is not changed) */
export function asReadOnlyField<T extends { meta?: object | null }>(field: T): T {
  return { ...field, meta: { ...field.meta, readonly: true } };
}

/** The field as a form shows it: read-only when the user may not write it */
export function withWriteAccess<T extends { field: string; meta?: object | null }>(
  field: T,
  permissions: FieldPermissions | undefined,
): T {
  return permissions?.writable && !permissions.writable.includes(field.field) ? asReadOnlyField(field) : field;
}
