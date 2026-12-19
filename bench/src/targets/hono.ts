/**
 * Hono with its default SmartRouter (picking RegExpRouter). Kept separate
 * from `hono-quick.ts` so AOT compilation does not bundle both routers.
 *
 * @module
 */

import { sValidator } from "@hono/standard-validator";
import { Hono } from "hono";
import { defineMiddleware } from "hono/handler";
import { host } from "./host.ts";
import { ItemSchema } from "./item.ts";

const auth = defineMiddleware<{ Variables: { user: { id: string } } }>(
  async (c, next) => {
    c.set("user", { id: "u1" });
    await next();
  },
);

const observe = defineMiddleware(async (_, next) => {
  await next();
});

const app = new Hono()
  .get("/ping", (c) => c.json({ pong: true }))
  .get("/users/:id", auth, observe, (c) =>
    c.json({ id: c.req.param("id"), by: c.get("user").id }),
  )
  .post("/items", sValidator("json", ItemSchema), (c) =>
    c.json(c.req.valid("json")),
  );

const server = Bun.serve({ port: 0, fetch: app.fetch });

host(server.port ?? 0);
