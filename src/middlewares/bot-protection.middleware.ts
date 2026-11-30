import { Request, Response, NextFunction } from "express";
import { errorResponse } from "../utils/response";

// AI crawlers, scrapers and SEO bots by their user-agent tokens. Kept specific on purpose: a loose
// match like "bot" would also catch partner and payment provider HTTP clients.
const BLOCKED_AGENT_PATTERN = new RegExp(
  [
    "gptbot", "chatgpt-user", "oai-searchbot", "claudebot", "claude-web", "claude-user", "anthropic-ai",
    "perplexitybot", "perplexity-user", "google-extended", "ccbot", "bytespider", "amazonbot",
    "applebot-extended", "meta-externalagent", "meta-externalfetcher", "facebookbot", "cohere-ai",
    "diffbot", "youbot", "imagesiftbot", "omgilibot", "timpibot", "petalbot", "semrushbot", "ahrefsbot",
    "mj12bot", "dotbot", "dataforseobot", "barkrowler", "scrapy", "headlesschrome", "phantomjs",
  ].join("|"),
  "i"
);

export const isBlockedAgent = (userAgent: string): boolean => BLOCKED_AGENT_PATTERN.test(userAgent);

// Browsers always send a user-agent, so a missing one is almost always a script probing the API.
// Server-to-server callbacks are mounted outside this check.
export function blockAutomatedClients(req: Request, res: Response, next: NextFunction): void {
  const userAgent = req.headers["user-agent"]?.trim();

  if (!userAgent || isBlockedAgent(userAgent)) {
    errorResponse(res, 403, "Automated clients are not allowed");
    return;
  }

  next();
}

export function setSecurityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noai, noimageai");
  next();
}
