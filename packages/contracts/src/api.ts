import type { V1ServiceName } from './services.js';

export const API_VERSION = 'v1';

export type ApiPath = `/${string}`;

export interface ApiRoute {
  readonly method: 'get' | 'post' | 'patch' | 'put' | 'delete';
  readonly path: ApiPath;
}

export function apiPath(path: ApiPath, version: string = API_VERSION): ApiPath {
  return `/${version}${path}`;
}

export const SERVICE_PORT = 3000;

export const PATHS = {
  forwardAuthVerify: apiPath('/auth/verify'),
  healthz: '/healthz',
} as const;

export const SERVICE_ROUTE_PREFIXES: Readonly<Record<V1ServiceName, readonly ApiPath[]>> = {
  auth: [apiPath('/auth')],
  ai: [apiPath('/ai')],
  records: [apiPath('/records'), apiPath('/links'), apiPath('/search')],
  notifications: [apiPath('/reminders'), apiPath('/notifications')],
};
