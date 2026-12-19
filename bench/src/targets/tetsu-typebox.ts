/**
 * Tetsu with a TypeBox DTO from `@tetsujs/typebox`, compiled once at
 * declaration instead of the hand-written checker the other targets
 * share. Kept in its own entry point so bundling or AOT-compiling
 * `tetsu.ts` does not pull `typebox` in.
 *
 * @module
 */

import { createApp, hook, route } from "@tetsujs/core";
import { tb, Type } from "@tetsujs/typebox";
import { host } from "./host.ts";

const ItemBody = tb(Type.Object({ name: Type.String(), qty: Type.Number() }));

const auth = hook.beforeParse(() => ({ user: { id: "u1" } }));

const observe = hook.afterResponse(() => undefined);

const routes = {
  ping: route({
    method: "GET",
    path: "/ping",
    handler: () => ({ pong: true }),
  }),

  user: route({
    method: "GET",
    path: "/users/:id",
    hooks: { beforeParse: [auth], afterResponse: [observe] },
    handler: (ctx) => ({ id: ctx.params.id, by: ctx.user.id }),
  }),

  items: route({
    method: "POST",
    path: "/items",
    schema: { body: ItemBody },
    handler: (ctx) => ctx.body,
  }),
};

const server = Bun.serve({ ...createApp({ routes }), port: 0 });

host(server.port ?? 0);
