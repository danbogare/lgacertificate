import { Request, Response, NextFunction } from "express";
import { errorResponse } from "../utils/response";

// Production only. req.secure honours X-Forwarded-Proto through the trusted proxy (see "trust proxy").
// GETs are redirected so browser hops like the Flutterwave return still land; anything else is refused,
// since redirecting a POST would drop its body and the credentials were already sent in the clear.
export function requireHttps(req: Request, res: Response, next: NextFunction): void {
  if (req.secure) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    next();
    return;
  }

  if (req.method === "GET" || req.method === "HEAD") {
    res.redirect(301, `https://${req.hostname}${req.originalUrl}`);
    return;
  }

  errorResponse(res, 403, "HTTPS is required");
}
