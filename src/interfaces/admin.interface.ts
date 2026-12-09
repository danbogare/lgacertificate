export interface ICreateAdminPayload {
  firstName: string;
  lastName: string;
  email: string;
  position: string;
  staffID: string;
  lga: string;
  phone: string;
}

export interface IAdminListQuery {
  page?: string;
  limit?: string;
  lga?: string;
}
