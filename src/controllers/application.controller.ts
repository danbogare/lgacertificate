import { Request, Response } from "express";
import { IApplicationService } from "../services/application.service";
import { ApplicationStatus } from "../models/application.model";
import { IUser } from "../models/user.model";
import { IAdmin } from "../models/admin.model";
import { IApplicationListQuery } from "../interfaces/application.interface";
import { CheckoutMethod, IPaymentRedirectQuery } from "../interfaces/payment.interface";
import { pickUploadedFiles } from "../middlewares/upload.middleware";
import { BadRequestError } from "../errors/error";
import { successResponse } from "../utils/response";
import { getAuditContext } from "../utils/request";

export interface IApplicationController {
  createApplication: (req: Request, res: Response) => Promise<void>;
  updateApplication: (req: Request, res: Response) => Promise<void>;
  payForApplication: (req: Request, res: Response) => Promise<void>;
  verifyPayment: (req: Request, res: Response) => Promise<void>;
  getUserApplications: (req: Request, res: Response) => Promise<void>;
  getUserApplication: (req: Request, res: Response) => Promise<void>;
  getApplicationForAdmin: (req: Request, res: Response) => Promise<void>;
  getPendingApplications: (req: Request, res: Response) => Promise<void>;
  getApprovedApplications: (req: Request, res: Response) => Promise<void>;
  getRejectedApplications: (req: Request, res: Response) => Promise<void>;
  reviewApplication: (req: Request, res: Response) => Promise<void>;
  getApplicationSummary: (req: Request, res: Response) => Promise<void>;
  getFilteredApplications: (req: Request, res: Response) => Promise<void>;
  downloadApplicationReport: (req: Request, res: Response) => Promise<void>;
}

const APPLICATION_UPLOAD_FIELDS = ["passport", "docFromCommunityHead"] as const;

export class ApplicationController implements IApplicationController {
  constructor(private readonly applicationService: IApplicationService) {}

  public createApplication = async (req: Request, res: Response): Promise<void> => {
    const uploads = pickUploadedFiles(req.files, APPLICATION_UPLOAD_FIELDS);

    const application = await this.applicationService.createApplication(req.user as IUser, req.body, uploads);

    successResponse(res, "application saved, awaiting payment", { application });
  };

  public updateApplication = async (req: Request, res: Response): Promise<void> => {
    const uploads = pickUploadedFiles(req.files, APPLICATION_UPLOAD_FIELDS);

    const application = await this.applicationService.updateApplication(
      req.user as IUser,
      req.params.id as string,
      req.body,
      uploads
    );

    const message =
      application.status === ApplicationStatus.PENDING_PAYMENT
        ? "application updated, awaiting payment"
        : "application updated, awaiting approval";
    successResponse(res, message, { application });
  };

  public payForApplication = async (req: Request, res: Response): Promise<void> => {
    const result = await this.applicationService.payForApplication(
      req.user as IUser,
      req.params.id as string,
      req.body.paymentMethod as CheckoutMethod
    );

    const message =
      result.paymentMethod === CheckoutMethod.ONLINE
        ? "redirect to payment link"
        : "Dynamic partner account created successfully.";
    successResponse(res, message, result);
  };

  // Flutterwave redirects the applicant here after checkout
  public verifyPayment = async (req: Request, res: Response): Promise<void> => {
    const result = await this.applicationService.verifyPayment(req.query as IPaymentRedirectQuery);

    if (result.alreadyVerified) {
      successResponse(res, "transaction successful", { transaction: result.transaction });
      return;
    }

    res.redirect(result.redirectUrl);
  };

  public getUserApplications = async (req: Request, res: Response): Promise<void> => {
    const applications = await this.applicationService.getUserApplications(req.user as IUser);

    successResponse(res, "applications retrieved successfully", { applications });
  };

  public getUserApplication = async (req: Request, res: Response): Promise<void> => {
    const application = await this.applicationService.getUserApplication(req.user as IUser, req.params.id as string);

    successResponse(res, "application retrieved successfully", { application });
  };

  public getApplicationForAdmin = async (req: Request, res: Response): Promise<void> => {
    const application = await this.applicationService.getApplicationForAdmin(
      req.admin as IAdmin,
      req.params.id as string
    );

    successResponse(res, "application retrieved successfully", { application });
  };

  public getPendingApplications = async (req: Request, res: Response): Promise<void> => {
    const applications = await this.applicationService.getApplicationsByStatus(
      req.admin as IAdmin,
      ApplicationStatus.PENDING
    );

    successResponse(res, "pending application retrieved successfully", { applications });
  };

  public getApprovedApplications = async (req: Request, res: Response): Promise<void> => {
    const applications = await this.applicationService.getApplicationsByStatus(
      req.admin as IAdmin,
      ApplicationStatus.APPROVED
    );

    successResponse(res, "approved application retrieved successfully", { applications });
  };

  public getRejectedApplications = async (req: Request, res: Response): Promise<void> => {
    const applications = await this.applicationService.getApplicationsByStatus(
      req.admin as IAdmin,
      ApplicationStatus.REJECTED
    );

    successResponse(res, "rejected application retrieved successfully", { applications });
  };

  // ?approve=true approves; anything else rejects and requires a rejectionReason
  // ?approve=true approves; ?approve=false rejects and needs a rejectionReason in the body
  public reviewApplication = async (req: Request, res: Response): Promise<void> => {
    const { approve } = req.query;
    if (approve !== "true" && approve !== "false") throw new BadRequestError("approve must be true or false");

    const result = await this.applicationService.reviewApplication(
      req.admin as IAdmin,
      req.params.id as string,
      approve === "true",
      req.body.rejectionReason,
      getAuditContext(req)
    );

    if (result.approved) {
      successResponse(res, "application approved successfully", {
        certificateHash: result.certificateHash,
        application: result.application,
      });
      return;
    }

    successResponse(res, "application rejected successfully", { application: result.application });
  };

  public getApplicationSummary = async (req: Request, res: Response): Promise<void> => {
    const summary = await this.applicationService.getApplicationSummary(
      req.admin as IAdmin,
      req.query.lga as string | undefined,
      req.query.state as string | undefined
    );

    successResponse(res, "summary retrieved successfully", { summary });
  };

  public getFilteredApplications = async (req: Request, res: Response): Promise<void> => {
    const result = await this.applicationService.getFilteredApplications(
      req.admin as IAdmin,
      req.query as IApplicationListQuery,
      getAuditContext(req)
    );

    if (Array.isArray(result)) {
      successResponse(res, "filtered application(s) retrieved successfully", result);
      return;
    }

    successResponse(res, "filtered applications retrieved successfully", result);
  };

  public downloadApplicationReport = async (req: Request, res: Response): Promise<void> => {
    const { status, startDate, endDate, email, lga, state } = req.body;

    await this.applicationService.sendApplicationReport(
      req.admin as IAdmin,
      { status, startDate, endDate, email, lga, state },
      getAuditContext(req)
    );

    successResponse(res, "applications sent to email for download", {});
  };
}
