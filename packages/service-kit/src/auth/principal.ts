/** Who made the request, as established by the auth guard. */
export type Principal = UserPrincipal | ServicePrincipal;

/** The Hub user, on an external request that passed Traefik ForwardAuth. */
export interface UserPrincipal {
  kind: 'user';
  userId: string;
  deviceId?: string;
}

/** Another service, on an internal call with a service JWT. */
export interface ServicePrincipal {
  kind: 'service';
  service: string;
  scopes: readonly string[];
  /** The user on whose behalf the service acts (e.g. an AI tool call), if any. */
  actingUserId?: string;
}

export function hasScope(principal: Principal, scope: string): boolean {
  return principal.kind === 'service' && principal.scopes.includes(scope);
}
