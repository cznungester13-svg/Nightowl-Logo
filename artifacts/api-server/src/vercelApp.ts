import express, { type Request, type Response } from "express";

const app = express();

app.get(["/api/health", "/api/healthz"], (_req: Request, res: Response) => {
  res.status(200).json({ status: "ok", timestamp: new Date().toISOString() });
});

app.use(async (req: Request, res: Response, next) => {
  try {
    const { default: fullApp } = await import("./app.js");
    fullApp(req, res, next);
  } catch (error) {
    next(error);
  }
});

export default app;
