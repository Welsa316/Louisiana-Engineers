import { Hono } from "hono";
import { contactMessageSchema } from "@shared/schemas/contact";
import { allowedOrigins, originCheck } from "../auth/middleware";
import { withUser } from "../db/tx";
import { env, type Env } from "../env";
import { AppError, domainErrorCode } from "../http/errors";
import { validate } from "../http/validate";
import { clientIp } from "./auth";

export interface ContactRouteOptions {
  nodeEnv?: Env["NODE_ENV"];
  appOrigin?: string;
  trustProxy?: boolean;
  trustProxyHops?: number;
}

/**
 * `POST /api/contact`: the site's contact form. Open to anyone; the limits
 * and the email live in `submit_contact_message` (0026), which queues one
 * email to the organizers' address with the sender as its Reply-To. A form
 * with the hidden `website` field filled in is answered the same way and
 * dropped, so a bot learns nothing from the reply.
 */
export function createContactRoutes(options: ContactRouteOptions = {}): Hono {
  const origins = allowedOrigins(options.appOrigin ?? env.APP_ORIGIN, options.nodeEnv ?? env.NODE_ENV);
  const trustProxy = options.trustProxy ?? env.TRUST_PROXY;
  const trustProxyHops = options.trustProxyHops ?? env.TRUST_PROXY_HOPS;
  const app = new Hono();

  app.post("/", originCheck(origins), validate(contactMessageSchema), async (c) => {
    const { name, email, subject, message, website } = c.req.valid("json");
    if (website && website.trim() !== "") return c.json({}, 202);
    const ip = clientIp(c, trustProxy, trustProxyHops);
    try {
      await withUser(null, (db) =>
        db.query("SELECT submit_contact_message($1, $2, $3, $4, $5::inet)", [name, email, subject, message, ip]),
      );
    } catch (error) {
      if (domainErrorCode(error) === "rate_limited") throw new AppError(429, "rate_limited", "contact form limit");
      throw error;
    }
    return c.json({}, 202);
  });

  return app;
}

export const contactRoutes = createContactRoutes();
