import { Router } from "express";
import { IAuthController } from "../controllers/auth.controller";
import { IAuthMiddleware } from "../middlewares/auth.middleware";
import { validate } from "../middlewares/validation.middleware";
import { asyncHandler } from "../middlewares/async-handler.middleware";
import {
  loginSchema,
  resetPasswordSchema,
  signupSchema,
  verifyEmailSchema,
  verifyPhoneSchema,
} from "../validators/auth.validator";
import { changePasswordSchema } from "../validators/admin.validator";
import { emailSchema } from "../validators/common.validator";
import { createAuthRateLimiter } from "../middlewares/rate-limit.middleware";

// Mounted at /api/v1/auth
export class AuthRouter {
  private readonly router = Router();

  constructor(
    private readonly authController: IAuthController,
    private readonly authMiddleware: IAuthMiddleware
  ) {
    this.initializeRoutes();
  }

  public getRouter(): Router {
    return this.router;
  }

  private initializeRoutes(): void {
    const authLimiter = createAuthRateLimiter();

    this.router.post("/signup", authLimiter, validate(signupSchema), asyncHandler(this.authController.signup));
    this.router.post(
      "/email/verify",
      authLimiter,
      validate(verifyEmailSchema),
      asyncHandler(this.authController.verifyUserEmail)
    );
    this.router.post(
      "/email/request-verification",
      authLimiter,
      asyncHandler(this.authMiddleware.requireUser),
      asyncHandler(this.authController.requestEmailVerification)
    );
    this.router.post(
      "/phone/request-verification",
      authLimiter,
      asyncHandler(this.authMiddleware.requireUser),
      asyncHandler(this.authController.requestPhoneVerification)
    );
    this.router.post(
      "/phone/verify",
      authLimiter,
      asyncHandler(this.authMiddleware.requireUser),
      validate(verifyPhoneSchema),
      asyncHandler(this.authController.verifyUserPhone)
    );
    this.router.post("/login", authLimiter, validate(loginSchema), asyncHandler(this.authController.login));
    this.router.post(
      "/change-password",
      asyncHandler(this.authMiddleware.requireUser),
      validate(changePasswordSchema),
      asyncHandler(this.authController.changePassword)
    );
    this.router.post(
      "/forgot-password",
      authLimiter,
      validate(emailSchema),
      asyncHandler(this.authController.forgotPassword)
    );
    this.router.post(
      "/reset-password",
      authLimiter,
      validate(resetPasswordSchema),
      asyncHandler(this.authController.resetPassword)
    );
    this.router.post("/resend-otp", authLimiter, validate(emailSchema), asyncHandler(this.authController.resendOTP));
  }
}
