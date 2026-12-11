export interface ICreateApplicationPayload {
  fullNames: string;
  placeOfOrigin: string;
  homeAddress: string;
  residentialAddress?: string;
  dateOfBirth: string;
  placeOfBirth: string;
  fatherName: string;
  fatherHomeAddress: string;
  fatherPhone: string;
  motherName: string;
  motherHomeAddress?: string;
  motherMaidenName: string;
  purpose: string;
  phone: string;
  communityHeadName?: string;
  communityHeadContact?: string;
}

export interface IApplicationUploads {
  passport?: Express.Multer.File;
  communityHeadDocument?: Express.Multer.File;
}

export interface IApplicationFilters {
  status?: string;
  startDate?: string;
  endDate?: string;
}

export interface IApplicationListQuery extends IApplicationFilters {
  name?: string;
  email?: string;
  page?: string;
  limit?: string;
}

export interface IApplicationSummary {
  totalApplications: number;
  totalApproved: number;
  totalRejected: number;
  totalPending: number;
  todayCount: number;
  todayApproved: number;
  todayRejected: number;
  todayPending: number;
}
