import type { V1ServiceName } from './services.js';

/** Current REST API version; a breaking change means a new version in the path. */
export const API_VERSION = 'v1';

export type ApiPath = `/${string}`;

/** `/records/{id}` → `/v1/records/{id}`. */
export function apiPath(path: ApiPath, version: string = API_VERSION): ApiPath {
  return `/${version}${path}`;
}

/** Port every service listens on inside the Docker network. */
export const SERVICE_PORT = 3000;

export const PATHS = {
  /** ForwardAuth endpoint of auth, called by Traefik for every external request. */
  forwardAuthVerify: apiPath('/auth/verify'),
  /** Health check of every service: unversioned and not routed through Traefik. */
  healthz: '/healthz',
} as const;

/** Public path prefixes Traefik routes to each service of the first version. */
export const SERVICE_ROUTE_PREFIXES: Readonly<Record<V1ServiceName, readonly ApiPath[]>> = {
  auth: [apiPath('/auth')],
  ai: [apiPath('/ai')],
  records: [apiPath('/records'), apiPath('/links'), apiPath('/search')],
  notifications: [apiPath('/reminders'), apiPath('/notifications')],
};
