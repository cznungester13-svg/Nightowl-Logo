import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import healthRouter from "./health.js";
import adminRouter from "./admin.js";
import publicRouter from "./public.js";

const router: IRouter = Router();

router.use(healthRouter);
router.use(publicRouter);
router.use(adminRouter);

// Billing statically imports @workspace/db, which throws at import time when
// DATABASE_URL is unset. Load it lazily so a missing database degrades the
// billing routes to a clean 503 instead of taking down the whole API.
router.use(async (req: Request, res: Response, next: NextFunction) => {
  if (!req.path.startsWith("/checkout") && !req.path.startsWith("/admin/billing")) {
    next();
    return;
  }
  try {
    const { default: billingRouter } = await import("./billing.js");
    billingRouter(req, res, next);
  } catch (error) {
    req.log?.error({ err: error }, "Billing routes unavailable");
    res.status(503).json({
      error: "Billing is temporarily unavailable. Please try again shortly.",
    });
  }
});

export default router;
