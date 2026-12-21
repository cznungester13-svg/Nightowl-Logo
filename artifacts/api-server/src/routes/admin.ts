import {
  GetAdminMeResponse,
  GetAdminOverviewResponse,
  ListAdminLeadsQueryParams,
  ListAdminLeadsResponse,
  UpdateAdminLeadBody,
  UpdateAdminSiteSettingsBody,
} from "@workspace/api-zod";
import { and, count, desc, eq, gte, ilike, or, sql } from "drizzle-orm";
import { Router, type Request, type Response } from "express";
import { getAdminIdentity, requireAdmin } from "../middlewares/admin-auth.js";
import {
  dbUnavailable,
  getOrCreateSettings,
  loadDb,
  serializeLead,
  serializeSettings,
  type DbModule,
} from "./public.js";

export const adminRouter = Router();

function conversionRate(numerator: number, pageViews: number): number {
  if (pageViews <= 0) return 0;
  return Math.round((numerator / pageViews) * 1000) / 10;
}

async function requireDb(res: Response): Promise<DbModule | null> {
  const dbModule = await loadDb();
  if (!dbModule) dbUnavailable(res);
  return dbModule;
}

function parseLeadId(req: Request, res: Response): number | null {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid lead id." });
    return null;
  }
  return id;
}

// Identity check for the admin UI: any signed-in user may ask, and the
// response says whether they are on the admin allowlist. Every other admin
// route below is behind requireAdmin.
adminRouter.get("/admin/me", async (req: Request, res: Response) => {
  try {
    const identity = await getAdminIdentity(req);
    if (!identity) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    res.json(GetAdminMeResponse.parse(identity));
  } catch (error) {
    req.log?.error({ err: error }, "Unable to resolve admin identity");
    dbUnavailable(res);
  }
});

adminRouter.get(
  "/admin/overview",
  requireAdmin,
  async (req: Request, res: Response) => {
    const dbModule = await requireDb(res);
    if (!dbModule) return;
    const { db, leadsTable, analyticsEventsTable } = dbModule;
    try {
      const [totals] = await db
        .select({
          totalLeads: count(),
          newLeads: sql<number>`count(*) filter (where ${leadsTable.status} = 'new')::int`,
          qualifiedLeads: sql<number>`count(*) filter (where ${leadsTable.status} = 'qualified')::int`,
        })
        .from(leadsTable);
      const [views] = await db
        .select({ pageViews: count() })
        .from(analyticsEventsTable)
        .where(eq(analyticsEventsTable.type, "page_view"));
      const recentLeads = await db
        .select()
        .from(leadsTable)
        .orderBy(desc(leadsTable.createdAt))
        .limit(5);
      const totalLeads = totals?.totalLeads ?? 0;
      const pageViews = views?.pageViews ?? 0;
      res.json(
        GetAdminOverviewResponse.parse({
          totalLeads,
          newLeads: totals?.newLeads ?? 0,
          qualifiedLeads: totals?.qualifiedLeads ?? 0,
          pageViews,
          conversionRate: conversionRate(totalLeads, pageViews),
          recentLeads: recentLeads.map(serializeLead),
        }),
      );
    } catch (error) {
      req.log?.error({ err: error }, "Unable to load admin overview");
      dbUnavailable(res);
    }
  },
);

adminRouter.get(
  "/admin/leads",
  requireAdmin,
  async (req: Request, res: Response) => {
    const parsed = ListAdminLeadsQueryParams.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid lead filter." });
      return;
    }
    const dbModule = await requireDb(res);
    if (!dbModule) return;
    const { db, leadsTable } = dbModule;
    try {
      const conditions = [];
      if (parsed.data.status) {
        conditions.push(eq(leadsTable.status, parsed.data.status));
      }
      const search = parsed.data.search?.trim();
      if (search) {
        const pattern = `%${search.replace(/[%_\\]/g, "\\$&")}%`;
        conditions.push(
          or(
            ilike(leadsTable.name, pattern),
            ilike(leadsTable.email, pattern),
            ilike(leadsTable.message, pattern),
          ),
        );
      }
      const leads = await db
        .select()
        .from(leadsTable)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(leadsTable.createdAt))
        .limit(200);
      res.json(ListAdminLeadsResponse.parse(leads.map(serializeLead)));
    } catch (error) {
      req.log?.error({ err: error }, "Unable to list leads");
      dbUnavailable(res);
    }
  },
);

adminRouter.get(
  "/admin/leads/:id",
  requireAdmin,
  async (req: Request, res: Response) => {
    const id = parseLeadId(req, res);
    if (id === null) return;
    const dbModule = await requireDb(res);
    if (!dbModule) return;
    try {
      const [lead] = await dbModule.db
        .select()
        .from(dbModule.leadsTable)
        .where(eq(dbModule.leadsTable.id, id))
        .limit(1);
      if (!lead) {
        res.status(404).json({ error: "Lead not found." });
        return;
      }
      res.json(serializeLead(lead));
    } catch (error) {
      req.log?.error({ err: error }, "Unable to load lead");
      dbUnavailable(res);
    }
  },
);

adminRouter.patch(
  "/admin/leads/:id",
  requireAdmin,
  async (req: Request, res: Response) => {
    const id = parseLeadId(req, res);
    if (id === null) return;
    const parsed = UpdateAdminLeadBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid lead status." });
      return;
    }
    const dbModule = await requireDb(res);
    if (!dbModule) return;
    try {
      const [lead] = await dbModule.db
        .update(dbModule.leadsTable)
        .set({ status: parsed.data.status, updatedAt: new Date() })
        .where(eq(dbModule.leadsTable.id, id))
        .returning();
      if (!lead) {
        res.status(404).json({ error: "Lead not found." });
        return;
      }
      res.json(serializeLead(lead));
    } catch (error) {
      req.log?.error({ err: error }, "Unable to update lead");
      dbUnavailable(res);
    }
  },
);

adminRouter.get(
  "/admin/site-settings",
  requireAdmin,
  async (_req: Request, res: Response) => {
    const settings = await getOrCreateSettings();
    res.json(serializeSettings(settings));
  },
);

adminRouter.put(
  "/admin/site-settings",
  requireAdmin,
  async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const trim = (value: unknown) =>
      typeof value === "string" ? value.trim() : value;
    const parsed = UpdateAdminSiteSettingsBody.safeParse({
      heroTitle: trim(body.heroTitle),
      heroAccent: trim(body.heroAccent),
      heroDescription: trim(body.heroDescription),
      monthlyPrice: body.monthlyPrice,
      pricingBadge: trim(body.pricingBadge),
      contactEmail:
        typeof body.contactEmail === "string"
          ? body.contactEmail.trim().toLowerCase()
          : body.contactEmail,
    });
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid site settings." });
      return;
    }
    const dbModule = await requireDb(res);
    if (!dbModule) return;
    const { db, siteSettingsTable } = dbModule;
    try {
      const [settings] = await db
        .insert(siteSettingsTable)
        .values({ id: 1, ...parsed.data, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: siteSettingsTable.id,
          set: { ...parsed.data, updatedAt: new Date() },
        })
        .returning();
      if (!settings) {
        dbUnavailable(res);
        return;
      }
      res.json(serializeSettings(settings));
    } catch (error) {
      req.log?.error({ err: error }, "Unable to update site settings");
      dbUnavailable(res);
    }
  },
);

adminRouter.get(
  "/admin/analytics",
  requireAdmin,
  async (req: Request, res: Response) => {
    const rawDays = req.query.days;
    const days = rawDays === undefined ? 30 : Number(rawDays);
    if (![7, 30, 90].includes(days)) {
      res.status(400).json({ error: "days must be one of 7, 30, or 90." });
      return;
    }
    const dbModule = await requireDb(res);
    if (!dbModule) return;
    const { db, analyticsEventsTable, abuseCountersTable } = dbModule;
    try {
      const start = new Date();
      start.setUTCHours(0, 0, 0, 0);
      start.setUTCDate(start.getUTCDate() - (days - 1));
      const startDate = start.toISOString().slice(0, 10);

      const eventRows = await db
        .select({
          date: sql<string>`to_char(${analyticsEventsTable.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`,
          type: analyticsEventsTable.type,
          total: count(),
        })
        .from(analyticsEventsTable)
        .where(gte(analyticsEventsTable.createdAt, start))
        .groupBy(
          sql`to_char(${analyticsEventsTable.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`,
          analyticsEventsTable.type,
        );
      const abuseRows = await db
        .select({
          date: abuseCountersTable.bucketDate,
          endpoint: abuseCountersTable.endpoint,
          total: sql<number>`sum(${abuseCountersTable.count})::int`,
        })
        .from(abuseCountersTable)
        .where(gte(abuseCountersTable.bucketDate, startDate))
        .groupBy(abuseCountersTable.bucketDate, abuseCountersTable.endpoint);

      type Day = {
        date: string;
        pageViews: number;
        ctaClicks: number;
        contactSubmissions: number;
        blockedRequests: number;
      };
      const series: Day[] = [];
      const byDate = new Map<string, Day>();
      for (let i = 0; i < days; i += 1) {
        const date = new Date(start);
        date.setUTCDate(start.getUTCDate() + i);
        const key = date.toISOString().slice(0, 10);
        const day: Day = {
          date: key,
          pageViews: 0,
          ctaClicks: 0,
          contactSubmissions: 0,
          blockedRequests: 0,
        };
        series.push(day);
        byDate.set(key, day);
      }
      for (const row of eventRows) {
        const day = byDate.get(row.date);
        if (!day) continue;
        if (row.type === "page_view") day.pageViews += row.total;
        else if (row.type === "cta_click") day.ctaClicks += row.total;
        else if (row.type === "contact_submission") {
          day.contactSubmissions += row.total;
        }
      }
      let blockedLeadRequests = 0;
      let blockedAnalyticsRequests = 0;
      for (const row of abuseRows) {
        const day = byDate.get(row.date);
        if (day) day.blockedRequests += row.total;
        if (row.endpoint === "leads") blockedLeadRequests += row.total;
        else blockedAnalyticsRequests += row.total;
      }
      const pageViews = series.reduce((sum, day) => sum + day.pageViews, 0);
      const ctaClicks = series.reduce((sum, day) => sum + day.ctaClicks, 0);
      const contactSubmissions = series.reduce(
        (sum, day) => sum + day.contactSubmissions,
        0,
      );
      res.json({
        days,
        pageViews,
        ctaClicks,
        contactSubmissions,
        blockedRequests: blockedLeadRequests + blockedAnalyticsRequests,
        blockedLeadRequests,
        blockedAnalyticsRequests,
        conversionRate: conversionRate(contactSubmissions, pageViews),
        series,
      });
    } catch (error) {
      req.log?.error({ err: error }, "Unable to load admin analytics");
      dbUnavailable(res);
    }
  },
);

export default adminRouter;
