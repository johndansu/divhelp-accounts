import 'reflect-metadata';
import { RequestMethod, type Type } from '@nestjs/common';
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { ACCESS_KEY, type Access } from './actor.js';

/** One route the app serves, and the access rule the guard applies to it. */
export interface AppRoute {
  readonly method: string;
  readonly path: string;
  /** "public", "signed_in", "awaiting_code", "can a | b", or "NONE" (the guard refuses it). */
  readonly access: string;
}

function describeAccess(access: Access | undefined): string {
  if (access === undefined) return 'NONE';
  return access.kind === 'can' ? `can ${access.actions.join(' | ')}` : access.kind;
}

/**
 * Every route of every controller the app loads, read from Nest's own metadata, sorted. Tests
 * use it to check each route's rule against docs/03 (CLAUDE.md rule 12) and to try each write
 * route as a role that must be refused.
 */
export function appRoutes(root: Type): AppRoute[] {
  const seen = new Set<Type>();
  const controllers: Type[] = [];
  const visit = (module: Type) => {
    if (seen.has(module)) return;
    seen.add(module);
    // Dynamic modules (ScheduleModule.forRoot()) are objects, not classes, and add no routes.
    for (const imported of (Reflect.getMetadata(MODULE_METADATA.IMPORTS, module) ?? []) as Type[]) {
      if (typeof imported === 'function') visit(imported);
    }
    controllers.push(
      ...((Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, module) ?? []) as Type[]),
    );
  };
  visit(root);
  const routes: AppRoute[] = [];
  for (const controller of controllers) {
    const base = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
    const classAccess = Reflect.getMetadata(ACCESS_KEY, controller) as Access | undefined;
    const prototype = controller.prototype as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(prototype)) {
      const handler = prototype[name];
      if (name === 'constructor' || typeof handler !== 'function') continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      if (method === undefined) continue;
      const path = String(Reflect.getMetadata(PATH_METADATA, handler) ?? '');
      const access =
        (Reflect.getMetadata(ACCESS_KEY, handler) as Access | undefined) ?? classAccess;
      routes.push({
        method: RequestMethod[method],
        path: `/${[base, path].filter((part) => part !== '' && part !== '/').join('/')}`,
        access: describeAccess(access),
      });
    }
  }
  return routes.sort((a, b) => `${a.method} ${a.path}`.localeCompare(`${b.method} ${b.path}`));
}
