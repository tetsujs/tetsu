/**
 * Tetsu: three routes of a controller, one of them behind a
 * contributing hook and an observer.
 *
 * The core is read from its sources through the repository's `paths`, not
 * from the `dist` a user runs. The bundled and AOT targets in `http.ts`
 * compile this entry point directly, with no dynamic imports pulling in
 * optional packages.
 *
 * @module
 */

import { createApp, hook, route } from "@tetsujs/core";
import { host } from "./host.ts";
import { ItemSchema } from "./item.ts";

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
    schema: { body: ItemSchema },
    handler: (ctx) => ctx.body,
  }),
};

const server = Bun.serve({ ...createApp({ routes }), port: 0 });

host(server.port ?? 0);
