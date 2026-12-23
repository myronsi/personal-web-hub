export type Principal = UserPrincipal | ServicePrincipal;

export interface UserPrincipal {
  kind: 'user';
  userId: string;
  deviceId?: string;
}

export interface ServicePrincipal {
  kind: 'service';
  service: string;
  scopes: readonly string[];
  actingUserId?: string;
}

export function hasScope(principal: Principal, scope: string): boolean {
  return principal.kind === 'service' && principal.scopes.includes(scope);
}
