export interface UserItem {
  id: string;
  email: string | null;
  fullName: string | null;
  status: "approved" | "pending" | "disabled";
  createdAt: string;
  role: "supervisor" | "operador";
}
