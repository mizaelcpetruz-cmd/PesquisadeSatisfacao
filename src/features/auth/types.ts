export interface UserProfileAccess {
  userId: string;
  email: string | null;
  fullName: string | null;
  phone: string | null;
  status: "approved" | "pending" | "disabled";
  role: "supervisor" | "operador";
  requirePasswordChange: boolean;
  currentEnvironment: "test" | "production";
}
