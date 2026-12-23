export const SCOPES = {
  records: {
    read: 'records:read',
    write: 'records:write',
    delete: 'records:delete',
    toolCreateRecord: 'records:tool.create_record',
    toolUpdateRecord: 'records:tool.update_record',
    toolDeleteRecord: 'records:tool.delete_record',
    toolCreateLink: 'records:tool.create_link',
    toolUndo: 'records:tool.undo',
  },
  notifications: {
    write: 'notifications:write',
  },
} as const;

type ScopeGroups = typeof SCOPES;
export type KnownScope = {
  [TService in keyof ScopeGroups]: ScopeGroups[TService][keyof ScopeGroups[TService]];
}[keyof ScopeGroups];

export const KNOWN_SCOPES: readonly KnownScope[] = Object.values(SCOPES).flatMap(
  (group) => Object.values(group) as KnownScope[],
);
