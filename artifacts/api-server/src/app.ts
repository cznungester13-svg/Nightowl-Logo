import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { pinoHttp } from "pino-http";
import { clerkMiddleware } from "@clerk/express";
import { publishableKeyFromHost } from "@clerk/shared/keys";
import { logger } from "./lib/logger.js";
import {
  CLERK_PROXY_PATH,
  clerkProxyMiddleware,
  getClerkProxyHost,
} from "./middlewares/clerkProxyMiddleware.js";

const app: Express = express();

// Trust only loopback/private ingress proxies. This lets Express recover the
// public client address without accepting spoofed forwarding headers from a
// request that reaches the service directly.
app.set("trust proxy", (address: string) => {
  const normalized = address.replace(/^::ffff:/, "");
  if (
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized.startsWith("10.") ||
    normalized.startsWith("192.168.") ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd")
  ) {
    return true;
  }

  const [first, second] = normalized.split(".").map(Number);
  return first === 172 && second >= 16 && second <= 31;
});

app.post(
  "/api/stripe/webhook",
  express.raw({ type: "application/json" }),
  async (req: Request, res: Response): Promise<void> => {
    const signature = req.headers["stripe-signature"];

    if (!signature) {
      res.status(400).json({ message: "Missing stripe-signature header." });
      return;
    }

    try {
      const normalizedSignature = Array.isArray(signature)
        ? signature[0]
        : signature;
      // Loaded lazily: webhookHandlers statically imports the database and
      // Stripe client, both of which throw at import time when unconfigured.
      // A static import would take down every non-health route with them.
      const { WebhookHandlers } = await import("./webhookHandlers.js");
      await WebhookHandlers.processWebhook(req.body as Buffer, normalizedSignature);
      res.status(200).json({ received: true });
    } catch (error) {
      logger.error({ err: error }, "Stripe webhook processing failed");
      res.status(400).json({ message: "Stripe webhook processing failed." });
    }
  },
);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req: any) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res: any) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(
  clerkMiddleware((req) => ({
    publishableKey: publishableKeyFromHost(
      getClerkProxyHost(req) ?? "",
      process.env.CLERK_PUBLISHABLE_KEY,
    ),
  })),
);

app.get("/api/health", (_req: Request, res: Response) => {
  res.status(200).json({ status: "ok", timestamp: new Date().toISOString() });
});

app.use(
  "/api",
  async (req: Request, res: Response, next): Promise<void> => {
    try {
      const { default: router } = await import("./routes/index.js");
      router(req, res, next);
    } catch (error) {
      next(error);
    }
  },
);

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: "Not found." });
});

// JSON error responses instead of Express's default HTML error page.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
  logger.error({ err: error }, "Unhandled API error");
  if (res.headersSent) return;
  res.status(500).json({ error: "Internal server error." });
});

export default app;
