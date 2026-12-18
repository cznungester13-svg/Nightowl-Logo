import { Router, type IRouter } from "express";
import healthRouter from "./health.js";
import adminRouter from "./admin.js";
import publicRouter from "./public.js";
import billingRouter from "./billing.js";

const router: IRouter = Router();

router.use(healthRouter);
router.use(publicRouter);
router.use(billingRouter);
router.use(adminRouter);

export default router;
