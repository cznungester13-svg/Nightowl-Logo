import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  CreateAnalyticsEventBody,
  CreateLeadBody,
  CreateLeadResponse,
  GetContactChallengeResponse,
  GetPublicSiteSettingsResponse,
} from "@workspace/api-zod";
import { sql } from "drizzle-orm";
import { Router, type Request, type Response } from "express";

const router = Router();

export type DbModule = typeof import("@workspace/db");

let dbModulePromise: Promise<DbModule | null> | null = null;

/**
 * Lazily load the database module. @workspace/db throws at import time when
 * DATABASE_URL is unset, so a static import would take down every route
 * (including ones that can answer without a database). Returns null when no
 * database is configured so callers can degrade gracefully.
 */
export function loadDb(): Promise<DbModule | null> {
  if (!process.env.DATABASE_URL) return Promise.resolve(null);
  dbModulePromise ??= import("@workspace/db").catch(() => null);
  return dbModulePromise;
}

export const DEFAULT_SITE_SETTINGS = {
  heroTitle: "Your business",
  heroAccent: "never sleeps.",
  heroDescription:
    "NightOwl handles the work that keeps you up — so you can finally switch off without your business going quiet.",
  monthlyPrice: 20,
  pricingBadge: "First six months",
  contactEmail: "hello@nightowl.work",
} as const;

export type SiteSettingsRecord = {
  heroTitle: string;
  heroAccent: string;
  heroDescription: string;
  monthlyPrice: number;
  pricingBadge: string;
  contactEmail: string;
  updatedAt: Date;
};

function defaultSettings(): SiteSettingsRecord {
  return { ...DEFAULT_SITE_SETTINGS, updatedAt: new Date(0) };
}

/**
 * Current landing-page settings, creating the singleton row (id = 1) with
 * defaults on first use. Falls back to the defaults when the database is
 * unavailable so the public site always renders; billing reads monthlyPrice
 * from here, so the displayed price and the charged price stay in sync.
 */
export async function getOrCreateSettings(): Promise<SiteSettingsRecord> {
  const dbModule = await loadDb();
  if (!dbModule) return defaultSettings();
  const { db, siteSettingsTable } = dbModule;
  try {
    const [existing] = await db
      .select()
      .from(siteSettingsTable)
      .where(sql`${siteSettingsTable.id} = 1`)
      .limit(1);
    if (existing) return existing;
    const [created] = await db
      .insert(siteSettingsTable)
      .values({ id: 1, ...DEFAULT_SITE_SETTINGS })
      .onConflictDoNothing({ target: siteSettingsTable.id })
      .returning();
    if (created) return created;
    const [row] = await db
      .select()
      .from(siteSettingsTable)
      .where(sql`${siteSettingsTable.id} = 1`)
      .limit(1);
    return row ?? defaultSettings();
  } catch {
    return defaultSettings();
  }
}

export function serializeSettings(settings: SiteSettingsRecord) {
  return GetPublicSiteSettingsResponse.parse({
    heroTitle: settings.heroTitle,
    heroAccent: settings.heroAccent,
    heroDescription: settings.heroDescription,
    monthlyPrice: settings.monthlyPrice,
    pricingBadge: settings.pricingBadge,
    contactEmail: settings.contactEmail,
    updatedAt: settings.updatedAt,
  });
}

export type LeadRecord = {
  id: number;
  name: string;
  email: string;
  message: string;
  status: "new" | "contacted" | "qualified" | "closed";
  createdAt: Date;
  updatedAt: Date;
};

export function serializeLead(lead: LeadRecord) {
  return CreateLeadResponse.parse({
    id: lead.id,
    name: lead.name,
    email: lead.email,
    message: lead.message,
    status: lead.status,
    createdAt: lead.createdAt,
    updatedAt: lead.updatedAt,
  });
}

// ---------------------------------------------------------------------------
// Abuse controls: signed contact challenge, honeypot, and rate limiting.
// No raw IP address is persisted; clients are identified by a salted hash.
// ---------------------------------------------------------------------------

type AbuseEndpoint = "leads" | "analytics_events";
type AbuseReason = "rate_limit" | "honeypot" | "timing" | "challenge";

const CHALLENGE_MAX_AGE_MS = 30 * 60 * 1000;
const CHALLENGE_MIN_AGE_MS = 2 * 1000;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMITS: Record<AbuseEndpoint, number> = {
  leads: 5,
  analytics_events: 120,
};

let ephemeralSecret: string | null = null;

function challengeSecret(): string {
  const configured =
    process.env.NIGHTOWL_CHALLENGE_SECRET ??
    process.env.SECRET_KEY ??
    process.env.NIGHTOWL_PRODUCTION_KEY ??
    process.env.CLERK_SECRET_KEY;
  if (configured) return configured;
  // Dev fallback only: tokens stop verifying across instances/restarts.
  ephemeralSecret ??= randomBytes(32).toString("hex");
  return ephemeralSecret;
}

function clientHash(req: Request): string {
  const forwarded = req.headers["x-forwarded-for"];
  const forwardedIp = (Array.isArray(forwarded) ? forwarded[0] : forwarded)
    ?.split(",")[0]
    ?.trim();
  const ip = forwardedIp || req.ip || "unknown";
  const userAgent = req.headers["user-agent"] ?? "";
  return createHash("sha256")
    .update(`${challengeSecret()}:${ip}:${userAgent}`)
    .digest("hex");
}

function signChallenge(payload: string): string {
  return createHmac("sha256", challengeSecret())
    .update(payload)
    .digest("base64url");
}

function issueChallenge(req: Request): string {
  const payload = Buffer.from(
    JSON.stringify({
      iat: Date.now(),
      nonce: randomBytes(12).toString("base64url"),
      client: clientHash(req),
    }),
  ).toString("base64url");
  return `${payload}.${signChallenge(payload)}`;
}

type ChallengeResult = "ok" | "timing" | "challenge";

function verifyChallenge(req: Request, token: string): ChallengeResult {
  const [payload, signature, ...rest] = token.split(".");
  if (!payload || !signature || rest.length > 0) return "challenge";
  const expected = Buffer.from(signChallenge(payload));
  const provided = Buffer.from(signature);
  if (
    expected.length !== provided.length ||
    !timingSafeEqual(expected, provided)
  ) {
    return "challenge";
  }
  let parsed: { iat?: unknown; client?: unknown };
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return "challenge";
  }
  if (typeof parsed.iat !== "number" || parsed.client !== clientHash(req)) {
    return "challenge";
  }
  const age = Date.now() - parsed.iat;
  if (age < 0 || age > CHALLENGE_MAX_AGE_MS) return "challenge";
  if (age < CHALLENGE_MIN_AGE_MS) return "timing";
  return "ok";
}

/** Best-effort abuse bookkeeping; never blocks or fails the request. */
export async function recordAbuse(
  endpoint: AbuseEndpoint,
  reason: AbuseReason,
): Promise<void> {
  const dbModule = await loadDb();
  if (!dbModule) return;
  const { db, abuseEventsTable, abuseCountersTable } = dbModule;
  const bucketDate = new Date().toISOString().slice(0, 10);
  try {
    await db.insert(abuseEventsTable).values({ endpoint, reason });
    await db
      .insert(abuseCountersTable)
      .values({ endpoint, reason, bucketDate, count: 1 })
      .onConflictDoUpdate({
        target: [
          abuseCountersTable.endpoint,
          abuseCountersTable.reason,
          abuseCountersTable.bucketDate,
        ],
        set: { count: sql`${abuseCountersTable.count} + 1` },
      });
  } catch {
    // Abuse telemetry must not affect the response.
  }
}

const memoryRateLimits = new Map<string, { windowStart: number; count: number }>();

/**
 * Fixed-window rate limit. Uses the nightowl_public_rate_limits table when a
 * database is available so limits hold across serverless instances, and an
 * in-memory fallback otherwise. Returns retry-after seconds when limited.
 */
async function checkRateLimit(
  req: Request,
  endpoint: AbuseEndpoint,
): Promise<number | null> {
  const limit = RATE_LIMITS[endpoint];
  const now = Date.now();
  const windowStart = Math.floor(now / RATE_WINDOW_MS) * RATE_WINDOW_MS;
  const retryAfter = Math.max(1, Math.ceil((windowStart + RATE_WINDOW_MS - now) / 1000));
  const hash = clientHash(req);

  const dbModule = await loadDb();
  if (dbModule) {
    const { db, publicRateLimitsTable } = dbModule;
    try {
      const [row] = await db
        .insert(publicRateLimitsTable)
        .values({
          endpoint,
          clientHash: hash,
          windowStartedAt: new Date(windowStart),
          requestCount: 1,
        })
        .onConflictDoUpdate({
          target: [
            publicRateLimitsTable.endpoint,
            publicRateLimitsTable.clientHash,
            publicRateLimitsTable.windowStartedAt,
          ],
          set: { requestCount: sql`${publicRateLimitsTable.requestCount} + 1` },
        })
        .returning({ requestCount: publicRateLimitsTable.requestCount });
      return row && row.requestCount > limit ? retryAfter : null;
    } catch {
      // Fall through to the in-memory limiter.
    }
  }

  const key = `${endpoint}:${hash}`;
  const entry = memoryRateLimits.get(key);
  if (!entry || entry.windowStart !== windowStart) {
    memoryRateLimits.set(key, { windowStart, count: 1 });
    return null;
  }
  entry.count += 1;
  return entry.count > limit ? retryAfter : null;
}

export function dbUnavailable(res: Response): void {
  res.status(503).json({
    error: "This service is temporarily unavailable. Please try again shortly.",
  });
}

router.get("/", (_req: Request, res: Response): void => {
  res.json({
    success: true,
    message: "NightOwl Logo API public endpoint is active.",
  });
});

router.get("/site-settings", async (_req: Request, res: Response) => {
  const settings = await getOrCreateSettings();
  res.json(serializeSettings(settings));
});

router.get("/contact-challenge", (req: Request, res: Response) => {
  res.json(GetContactChallengeResponse.parse({ token: issueChallenge(req) }));
});

router.post("/leads", async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const parsed = CreateLeadBody.safeParse({
    ...body,
    name: typeof body.name === "string" ? body.name.trim() : body.name,
    email:
      typeof body.email === "string"
        ? body.email.trim().toLowerCase()
        : body.email,
    message:
      typeof body.message === "string" ? body.message.trim() : body.message,
  });
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid submission. Please check the form and try again." });
    return;
  }

  if (parsed.data.website?.trim()) {
    await recordAbuse("leads", "honeypot");
    res.status(400).json({ error: "Invalid submission. Please check the form and try again." });
    return;
  }

  const challenge = verifyChallenge(req, parsed.data.botToken);
  if (challenge !== "ok") {
    await recordAbuse("leads", challenge);
    res.status(400).json({
      error:
        challenge === "timing"
          ? "That was a little too fast. Please wait a moment and try again."
          : "Contact protection expired. Please refresh the page and try again.",
    });
    return;
  }

  const retryAfter = await checkRateLimit(req, "leads");
  if (retryAfter !== null) {
    await recordAbuse("leads", "rate_limit");
    res.setHeader("Retry-After", String(retryAfter));
    res.status(429).json({ error: "Too many requests. Please wait a few minutes and try again." });
    return;
  }

  const dbModule = await loadDb();
  if (!dbModule) {
    dbUnavailable(res);
    return;
  }
  try {
    const [lead] = await dbModule.db
      .insert(dbModule.leadsTable)
      .values({
        name: parsed.data.name,
        email: parsed.data.email,
        message: parsed.data.message,
      })
      .returning();
    if (!lead) {
      dbUnavailable(res);
      return;
    }
    res.status(201).json(serializeLead(lead));
  } catch (error) {
    req.log?.error({ err: error }, "Unable to create lead");
    dbUnavailable(res);
  }
});

router.post("/analytics/events", async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const parsed = CreateAnalyticsEventBody.safeParse({
    ...body,
    label: typeof body.label === "string" ? body.label.trim() : body.label,
  });
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid event." });
    return;
  }

  const retryAfter = await checkRateLimit(req, "analytics_events");
  if (retryAfter !== null) {
    await recordAbuse("analytics_events", "rate_limit");
    res.setHeader("Retry-After", String(retryAfter));
    res.status(429).json({ error: "Too many requests." });
    return;
  }

  const dbModule = await loadDb();
  if (dbModule) {
    try {
      await dbModule.db.insert(dbModule.analyticsEventsTable).values({
        type: parsed.data.type,
        label: parsed.data.label ? parsed.data.label : null,
      });
    } catch (error) {
      // Analytics must never break the page; drop the event on DB failure.
      req.log?.error({ err: error }, "Unable to record analytics event");
    }
  }
  res.status(204).send();
});

export default router;
