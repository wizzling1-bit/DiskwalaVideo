// Temporary UI and service switches; set a flag to true to restore the feature.
export const FEATURE_FLAGS: Readonly<{
  authForms: boolean;
  payments: boolean;
  homeQuotaAndPromo: boolean;
}> = {
  authForms: false,
  payments: false,
  homeQuotaAndPromo: false
};
