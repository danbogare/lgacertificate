import { FilterQuery, Model } from "mongoose";
import { IAdmin } from "../models/admin.model";

// Never sent back when officials are listed
const HIDDEN_ADMIN_FIELDS = "-password -resetPasswordOTP -resetPasswordExpire";

// Removed officials are treated as missing everywhere except the email uniqueness check
const NOT_DELETED = { deletedAt: null };

export interface IAdminRepository {
  findById(id: unknown): Promise<IAdmin | null>;
  findByEmail(email: string): Promise<IAdmin | null>;
  findByEmailIncludingDeleted(email: string): Promise<IAdmin | null>;
  find(filter: FilterQuery<IAdmin>, skip: number, limit: number): Promise<IAdmin[]>;
  count(filter: FilterQuery<IAdmin>): Promise<number>;
  create(data: Partial<IAdmin>): Promise<IAdmin>;
  save(admin: IAdmin): Promise<IAdmin>;
}

export class AdminRepository implements IAdminRepository {
  constructor(private readonly adminModel: Model<IAdmin>) {}

  public async findById(id: unknown): Promise<IAdmin | null> {
    return await this.adminModel.findOne({ _id: id, ...NOT_DELETED }).exec();
  }

  public async findByEmail(email: string): Promise<IAdmin | null> {
    return await this.adminModel.findOne({ email, ...NOT_DELETED }).exec();
  }

  public async findByEmailIncludingDeleted(email: string): Promise<IAdmin | null> {
    return await this.adminModel.findOne({ email }).exec();
  }

  public async find(filter: FilterQuery<IAdmin>, skip: number, limit: number): Promise<IAdmin[]> {
    return await this.adminModel
      .find({ ...filter, ...NOT_DELETED })
      .select(HIDDEN_ADMIN_FIELDS)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .exec();
  }

  public async count(filter: FilterQuery<IAdmin>): Promise<number> {
    return await this.adminModel.countDocuments({ ...filter, ...NOT_DELETED }).exec();
  }

  public async create(data: Partial<IAdmin>): Promise<IAdmin> {
    return await this.adminModel.create(data);
  }

  public async save(admin: IAdmin): Promise<IAdmin> {
    return await admin.save();
  }
}
