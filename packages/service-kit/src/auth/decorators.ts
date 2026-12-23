import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { Principal } from './principal.js';

export const IS_PUBLIC = 'hub:public';
export const ALLOWED_PRINCIPALS = 'hub:allowed-principals';
export const REQUIRED_SCOPES = 'hub:required-scopes';

export const Public = () => SetMetadata(IS_PUBLIC, true);

export const AllowPrincipals = (...kinds: Principal['kind'][]) =>
  SetMetadata(ALLOWED_PRINCIPALS, kinds);

export const InternalOnly =
  (...scopes: string[]) =>
  (target: object, key?: string | symbol, descriptor?: PropertyDescriptor) => {
    SetMetadata(ALLOWED_PRINCIPALS, ['service'])(
      target,
      key as string,
      descriptor as PropertyDescriptor,
    );
    SetMetadata(REQUIRED_SCOPES, scopes)(target, key as string, descriptor as PropertyDescriptor);
  };

export const RequireScopes = (...scopes: string[]) => SetMetadata(REQUIRED_SCOPES, scopes);

export interface RequestWithPrincipal extends Request {
  principal?: Principal;
}

export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Principal | undefined => {
    return context.switchToHttp().getRequest<RequestWithPrincipal>().principal;
  },
);
