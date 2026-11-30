// Email header logo; left out entirely when the LGA hasn't uploaded one
export const lgaLogoImage = (logoUrl: string | null): string =>
  logoUrl
    ? `<img src="${logoUrl}" alt="LGA Logo" style="width: 80px; height: 80px; object-fit: contain; margin-bottom: 15px; display: block; margin-left: auto; margin-right: auto;">`
    : "";
