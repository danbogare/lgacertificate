import { Request, Response } from "express";
import { IPaymentService } from "../services/payment.service";
import { IUser } from "../models/user.model";
import { successResponse } from "../utils/response";

export interface ITransactionController {
  getPaymentStatus: (req: Request, res: Response) => Promise<void>;
}

export class TransactionController implements ITransactionController {
  constructor(private readonly paymentService: IPaymentService) {}

  // A payment that is not confirmed yet is still a 200, with status "pending"
  public getPaymentStatus = async (req: Request, res: Response): Promise<void> => {
    const payment = await this.paymentService.getPaymentStatus(
      String((req.user as IUser)._id),
      req.params.sourceId as string,
      req.query.source as string | undefined
    );

    successResponse(res, "payment status retrieved", payment);
  };
}
